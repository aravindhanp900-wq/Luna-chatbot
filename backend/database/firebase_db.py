from __future__ import annotations

import json
import os
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import requests
from fastapi import HTTPException, status
from requests.adapters import HTTPAdapter

try:
    import firebase_admin
    from firebase_admin import credentials as fb_credentials
    from firebase_admin import firestore as fb_firestore
except ImportError:
    firebase_admin = None  # type: ignore
    fb_credentials = None  # type: ignore
    fb_firestore = None  # type: ignore

from config import BASE_DIR, get_settings

# Shared HTTP session with expanded pool for concurrent Firestore REST keep-alive connections
_REST_SESSION = requests.Session()
_REST_ADAPTER = HTTPAdapter(pool_connections=32, pool_maxsize=32)
_REST_SESSION.mount("https://", _REST_ADAPTER)
_REST_SESSION.mount("http://", _REST_ADAPTER)


# ---------- Firestore REST Value Encoding / Decoding ----------

def _to_firestore_value(val: Any) -> Dict[str, Any]:
    if val is None:
        return {"nullValue": None}
    if isinstance(val, bool):
        return {"booleanValue": val}
    if isinstance(val, int):
        return {"integerValue": str(val)}
    if isinstance(val, float):
        return {"doubleValue": val}
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=timezone.utc)
        return {"timestampValue": dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")}
    if isinstance(val, list):
        return {"arrayValue": {"values": [_to_firestore_value(v) for v in val]}}
    if isinstance(val, dict):
        return {
            "mapValue": {
                "fields": {str(k): _to_firestore_value(v) for k, v in val.items()}
            }
        }
    return {"stringValue": str(val)}


def _from_firestore_value(wrapped: Dict[str, Any]) -> Any:
    if "nullValue" in wrapped:
        return None
    if "booleanValue" in wrapped:
        return bool(wrapped["booleanValue"])
    if "integerValue" in wrapped:
        return int(wrapped["integerValue"])
    if "doubleValue" in wrapped:
        return float(wrapped["doubleValue"])
    if "timestampValue" in wrapped:
        raw = wrapped["timestampValue"].replace("Z", "+00:00")
        try:
            return datetime.fromisoformat(raw)
        except ValueError:
            return wrapped["timestampValue"]
    if "stringValue" in wrapped:
        return wrapped["stringValue"]
    if "arrayValue" in wrapped:
        vals = wrapped["arrayValue"].get("values", [])
        return [_from_firestore_value(v) for v in vals]
    if "mapValue" in wrapped:
        fields = wrapped["mapValue"].get("fields", {})
        return {k: _from_firestore_value(v) for k, v in fields.items()}
    return None


def _doc_from_rest(raw_doc: Dict[str, Any]) -> Dict[str, Any]:
    name = raw_doc.get("name", "")
    doc_id = name.rsplit("/", 1)[-1] if "/" in name else uuid.uuid4().hex
    fields = raw_doc.get("fields", {})
    parsed = {k: _from_firestore_value(v) for k, v in fields.items()}
    parsed["_id"] = doc_id
    return parsed


def _fields_to_rest(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {
        str(k): _to_firestore_value(v)
        for k, v in doc.items()
        if k != "_id"
    }


def _matches_query(doc: Dict[str, Any], query: Dict[str, Any]) -> bool:
    for key, val in query.items():
        if key == "$or":
            if not any(_matches_query(doc, sub) for sub in val):
                return False
            continue

        if "." in key:
            parts = key.split(".")
            if (
                parts == ["messages", "content"]
                and isinstance(val, dict)
                and "$regex" in val
            ):
                pattern = val["$regex"]
                flags = re.IGNORECASE if "i" in val.get("$options", "") else 0
                if not any(
                    re.search(pattern, m.get("content", ""), flags)
                    for m in doc.get("messages", [])
                ):
                    return False
                continue

        doc_val = doc.get(key)
        if key == "_id":
            doc_val = str(doc_val)
        if isinstance(val, dict):
            if "$in" in val:
                targets = [str(x) if key == "_id" else x for x in val["$in"]]
                if doc_val not in targets:
                    return False
            if "$regex" in val:
                flags = re.IGNORECASE if "i" in val.get("$options", "") else 0
                if not re.search(val["$regex"], str(doc_val or ""), flags):
                    return False
        else:
            target = str(val) if key == "_id" else val
            if doc_val != target:
                return False
    return True


def _apply_update_ops(doc: Dict[str, Any], update: Dict[str, Any]) -> Dict[str, Any]:
    updated = dict(doc)
    if "$set" in update:
        for k, v in update["$set"].items():
            updated[k] = v
    if "$push" in update:
        for k, v in update["$push"].items():
            arr = list(updated.get(k) or [])
            if isinstance(v, dict) and "$each" in v:
                arr.extend(v["$each"])
            else:
                arr.append(v)
            updated[k] = arr
    return updated


class InsertResult:
    def __init__(self, inserted_id: str) -> None:
        self.inserted_id = inserted_id


class DeleteResult:
    def __init__(self, deleted_count: int) -> None:
        self.deleted_count = deleted_count


class FirestoreCursor:
    def __init__(self, docs: List[Dict[str, Any]]) -> None:
        self._docs = docs

    def sort(self, key: str, direction: int) -> "FirestoreCursor":
        def _sort_key(d: Dict[str, Any]):
            v = d.get(key)
            if isinstance(v, datetime):
                return v.timestamp()
            return v or 0

        self._docs.sort(key=_sort_key, reverse=(direction < 0))
        return self

    def limit(self, count: int) -> "FirestoreCursor":
        self._docs = self._docs[:count]
        return self

    def __iter__(self):
        return iter(self._docs)


class FirestoreCollection:
    """
    Unified Firestore collection adapter supporting both:
    - firebase-admin SDK (`admin_client`) when service account credentials exist
    - Cloud Firestore REST API (`rest_base` + `api_key`) for client-config setups
    """

    def __init__(
        self,
        name: str,
        admin_client: Any = None,
        project_id: str = "",
        api_key: str = "",
    ) -> None:
        self.name = name
        self._admin_client = admin_client
        self._project_id = project_id
        self._api_key = api_key
        self._rest_base = (
            f"https://firestore.googleapis.com/v1/projects/{project_id}"
            f"/databases/(default)/documents/{name}"
        )
        self._run_query_url = (
            f"https://firestore.googleapis.com/v1/projects/{project_id}"
            f"/databases/(default)/documents:runQuery"
        )

    def create_index(self, *_args, **_kwargs) -> None:
        return None

    def _list_all_rest(self) -> List[Dict[str, Any]]:
        docs: List[Dict[str, Any]] = []
        page_token: Optional[str] = None
        while True:
            params: Dict[str, Any] = {"key": self._api_key, "pageSize": 200}
            if page_token:
                params["pageToken"] = page_token
            resp = _REST_SESSION.get(self._rest_base, params=params, timeout=10)
            if resp.status_code == 404:
                break
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=_sanitize_firestore_error(resp.status_code, resp.text),
                )
            payload = resp.json()
            for raw in payload.get("documents", []):
                docs.append(_doc_from_rest(raw))
            page_token = payload.get("nextPageToken")
            if not page_token:
                break
        return docs

    def _query_eq_rest(self, field: str, value: str) -> Optional[List[Dict[str, Any]]]:
        """Server-side equality query via Firestore REST :runQuery to avoid full collection scans."""
        body = {
            "structuredQuery": {
                "from": [{"collectionId": self.name}],
                "where": {
                    "fieldFilter": {
                        "field": {"fieldPath": field},
                        "op": "EQUAL",
                        "value": {"stringValue": value},
                    }
                },
            }
        }
        try:
            resp = _REST_SESSION.post(
                self._run_query_url,
                params={"key": self._api_key},
                json=body,
                timeout=10,
            )
            if resp.status_code != 200:
                return None
            docs: List[Dict[str, Any]] = []
            for entry in resp.json() or []:
                raw_doc = entry.get("document")
                if raw_doc:
                    docs.append(_doc_from_rest(raw_doc))
            return docs
        except Exception:
            return None

    def _list_by_filter(self, query: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Use single-field equality filter when available (`user_id` or `email`) before Python matching."""
        filter_field: Optional[str] = None
        for cand in ("user_id", "email"):
            if cand in query and isinstance(query[cand], str):
                filter_field = cand
                break

        if filter_field is not None:
            val = query[filter_field]
            if self._admin_client is not None:
                docs: List[Dict[str, Any]] = []
                snaps = (
                    self._admin_client.collection(self.name)
                    .where(filter_field, "==", val)
                    .stream()
                )
                for snap in snaps:
                    data = snap.to_dict() or {}
                    data["_id"] = snap.id
                    docs.append(data)
                return docs
            filtered = self._query_eq_rest(filter_field, val)
            if filtered is not None:
                return filtered

        return self._list_all()

    def _list_all(self) -> List[Dict[str, Any]]:
        if self._admin_client is not None:
            docs: List[Dict[str, Any]] = []
            for snap in self._admin_client.collection(self.name).stream():
                data = snap.to_dict() or {}
                data["_id"] = snap.id
                docs.append(data)
            return docs
        return self._list_all_rest()

    def _get_by_id(self, doc_id: str) -> Optional[Dict[str, Any]]:
        if self._admin_client is not None:
            snap = self._admin_client.collection(self.name).document(doc_id).get()
            if not snap.exists:
                return None
            data = snap.to_dict() or {}
            data["_id"] = snap.id
            return data

        url = f"{self._rest_base}/{doc_id}"
        resp = _REST_SESSION.get(url, params={"key": self._api_key}, timeout=10)
        if resp.status_code == 404:
            return None
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=_sanitize_firestore_error(resp.status_code, resp.text),
            )
        return _doc_from_rest(resp.json())

    def find_one(self, query: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if set(query.keys()) == {"_id"} and not isinstance(query["_id"], dict):
            return self._get_by_id(str(query["_id"]))

        if "_id" in query and not isinstance(query["_id"], dict):
            candidate = self._get_by_id(str(query["_id"]))
            if candidate and _matches_query(candidate, query):
                return candidate
            return None

        for doc in self._list_by_filter(query):
            if _matches_query(doc, query):
                return doc
        return None

    def find(self, query: Dict[str, Any]) -> FirestoreCursor:
        matched = [
            doc for doc in self._list_by_filter(query) if _matches_query(doc, query)
        ]
        return FirestoreCursor(matched)

    def insert_one(self, doc: Dict[str, Any]) -> InsertResult:
        doc_id = str(doc.get("_id") or uuid.uuid4().hex)
        payload_doc = {k: v for k, v in doc.items() if k != "_id"}

        if self._admin_client is not None:
            self._admin_client.collection(self.name).document(doc_id).set(payload_doc)
            return InsertResult(doc_id)

        url = self._rest_base
        resp = _REST_SESSION.post(
            url,
            params={"key": self._api_key, "documentId": doc_id},
            json={"fields": _fields_to_rest(payload_doc)},
            timeout=10,
        )
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=_sanitize_firestore_error(resp.status_code, resp.text),
            )
        return InsertResult(doc_id)

    def _save_doc(self, doc_id: str, doc: Dict[str, Any]) -> None:
        payload_doc = {k: v for k, v in doc.items() if k != "_id"}
        if self._admin_client is not None:
            self._admin_client.collection(self.name).document(doc_id).set(payload_doc)
            return

        url = f"{self._rest_base}/{doc_id}"
        resp = _REST_SESSION.patch(
            url,
            params={"key": self._api_key},
            json={"fields": _fields_to_rest(payload_doc)},
            timeout=10,
        )
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=_sanitize_firestore_error(resp.status_code, resp.text),
            )

    def save_doc_direct(self, doc_id: str, doc: Dict[str, Any]) -> None:
        """Persist an already-loaded document directly without an extra find_one GET."""
        self._save_doc(doc_id, doc)

    def update_one(self, query: Dict[str, Any], update: Dict[str, Any]) -> None:
        existing = self.find_one(query)
        if not existing:
            return
        updated = _apply_update_ops(existing, update)
        self._save_doc(str(existing["_id"]), updated)

    def find_one_and_update(
        self,
        query: Dict[str, Any],
        update: Dict[str, Any],
        return_document: bool = True,
    ) -> Optional[Dict[str, Any]]:
        _ = return_document
        existing = self.find_one(query)
        if not existing:
            return None
        updated = _apply_update_ops(existing, update)
        self._save_doc(str(existing["_id"]), updated)
        return updated

    def delete_one(self, query: Dict[str, Any]) -> DeleteResult:
        existing = self.find_one(query)
        if not existing:
            return DeleteResult(0)
        doc_id = str(existing["_id"])
        if self._admin_client is not None:
            self._admin_client.collection(self.name).document(doc_id).delete()
            return DeleteResult(1)

        url = f"{self._rest_base}/{doc_id}"
        resp = _REST_SESSION.delete(url, params={"key": self._api_key}, timeout=10)
        if resp.status_code == 404:
            return DeleteResult(0)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=_sanitize_firestore_error(resp.status_code, resp.text),
            )
        return DeleteResult(1)


class FirestoreDatabase:
    """Provides collection accessors (`db['users']`, `db['conversations']`, `db['files']`)."""

    def __init__(
        self,
        admin_client: Any = None,
        project_id: str = "",
        api_key: str = "",
    ) -> None:
        self._admin_client = admin_client
        self._project_id = project_id
        self._api_key = api_key
        self._cols: Dict[str, FirestoreCollection] = {}

    def __getitem__(self, name: str) -> FirestoreCollection:
        if name not in self._cols:
            self._cols[name] = FirestoreCollection(
                name=name,
                admin_client=self._admin_client,
                project_id=self._project_id,
                api_key=self._api_key,
            )
        return self._cols[name]


def _sanitize_firestore_error(status_code: int, raw_text: str) -> str:
    if status_code == 403 or "PERMISSION_DENIED" in raw_text:
        return (
            "Firebase Firestore returned 403 PERMISSION_DENIED. "
            "Publish open/rule-enabled Firestore Rules in Firebase Console for project "
            "'chatbot-cb242' OR place your Firebase service account JSON at "
            "backend/serviceAccountKey.json."
        )
    if status_code == 404:
        return "Firebase Firestore database not found for project. Enable Firestore in Firebase Console."
    clean = raw_text.replace("\n", " ")[:220]
    return f"Firebase Firestore error ({status_code}): {clean}"


class FirebaseManager:
    """Manages Firebase Firestore connection lifecycle and verification."""

    def __init__(self) -> None:
        self._admin_client: Any = None
        self._db: Optional[Any] = None
        self._mode: str = "uninitialized"
        self._last_error: Optional[str] = None
        self._is_injected_test_db: bool = False
        self._last_ping_time: float = 0.0
        self._last_ping_ok: bool = False

    def _init_admin_client(self) -> Any:
        if firebase_admin is None or fb_firestore is None or fb_credentials is None:
            return None

        settings = get_settings()
        cred_obj = None
        sa_json = settings.FIREBASE_SERVICE_ACCOUNT_JSON.strip()
        sa_path_str = settings.FIREBASE_SERVICE_ACCOUNT_PATH.strip()

        if sa_json.startswith("{"):
            cred_obj = fb_credentials.Certificate(json.loads(sa_json))
        else:
            candidates = []
            if sa_path_str:
                p = Path(sa_path_str)
                candidates.append(p if p.is_absolute() else BASE_DIR / p)
            candidates.append(BASE_DIR / "serviceAccountKey.json")
            for cand in candidates:
                if cand.exists() and cand.is_file():
                    cred_obj = fb_credentials.Certificate(str(cand))
                    break

        if cred_obj is None:
            return None

        if not firebase_admin._apps:
            firebase_admin.initialize_app(
                cred_obj,
                {"projectId": settings.FIREBASE_PROJECT_ID},
            )
        return fb_firestore.client()

    def connect(self) -> Optional[Any]:
        settings = get_settings()
        project_id = settings.FIREBASE_PROJECT_ID.strip()
        api_key = settings.FIREBASE_API_KEY.strip()

        if not project_id:
            self._last_error = "FIREBASE_PROJECT_ID is not configured in backend/.env."
            self._db = None
            return None

        try:
            admin_client = self._init_admin_client()
            if admin_client is not None:
                # Verify live connectivity
                list(admin_client.collection("_health").limit(1).stream())
                self._admin_client = admin_client
                self._db = FirestoreDatabase(
                    admin_client=admin_client,
                    project_id=project_id,
                    api_key=api_key,
                )
                self._mode = "firebase_admin_sdk"
                self._is_injected_test_db = False
                self._last_error = None
                return self._db
        except Exception as exc:
            self._last_error = f"Firebase Admin SDK error: {str(exc)[:220]}"
            self._db = None
            return None

        if not api_key:
            self._last_error = "FIREBASE_API_KEY is not configured in backend/.env."
            self._db = None
            return None

        # Verify Firestore REST API accessibility with configured projectId + apiKey
        probe_url = (
            f"https://firestore.googleapis.com/v1/projects/{project_id}"
            f"/databases/(default)/documents/users"
        )
        try:
            resp = _REST_SESSION.get(
                probe_url,
                params={"key": api_key, "pageSize": 1},
                timeout=8,
            )
            if resp.status_code in (200, 404):
                self._admin_client = None
                self._db = FirestoreDatabase(
                    admin_client=None,
                    project_id=project_id,
                    api_key=api_key,
                )
                self._mode = "firestore_rest_api"
                self._is_injected_test_db = False
                self._last_error = None
                return self._db

            self._last_error = _sanitize_firestore_error(resp.status_code, resp.text)
            self._db = None
            return None
        except requests.RequestException as exc:
            self._last_error = f"Firebase Firestore network error: {str(exc)[:200]}"
            self._db = None
            return None

    def ping(self, force: bool = False) -> bool:
        """Verify live Firebase Firestore connectivity with a short 10s healthy cache."""
        if self._is_injected_test_db and self._db is not None:
            return True
        now = time.monotonic()
        if not force and self._db is not None and self._last_ping_ok and (now - self._last_ping_time) < 10.0:
            return True
        if self._db is None:
            ok = self.connect() is not None
            self._last_ping_time = now
            self._last_ping_ok = ok
            return ok
        try:
            if self._admin_client is not None:
                list(self._admin_client.collection("_health").limit(1).stream())
                self._last_error = None
                self._last_ping_time = now
                self._last_ping_ok = True
                return True
            settings = get_settings()
            probe_url = (
                f"https://firestore.googleapis.com/v1/projects/{settings.FIREBASE_PROJECT_ID}"
                f"/databases/(default)/documents/users"
            )
            resp = _REST_SESSION.get(
                probe_url,
                params={"key": settings.FIREBASE_API_KEY, "pageSize": 1},
                timeout=6,
            )
            if resp.status_code in (200, 404):
                self._last_error = None
                self._last_ping_time = now
                self._last_ping_ok = True
                return True
            self._last_error = _sanitize_firestore_error(resp.status_code, resp.text)
            self._db = None
            self._last_ping_ok = False
            return False
        except Exception as exc:
            self._last_error = f"Firebase Firestore ping error: {str(exc)[:200]}"
            self._db = None
            self._last_ping_ok = False
            return False

    def set_database(self, db: Any) -> None:
        """Inject an in-memory database instance for unit testing."""
        self._db = db
        self._admin_client = None
        self._mode = "in_memory_test"
        self._is_injected_test_db = True
        self._last_error = None

    def close(self) -> None:
        self._admin_client = None
        self._db = None
        self._is_injected_test_db = False

    @property
    def is_connected(self) -> bool:
        return self._db is not None

    @property
    def mode(self) -> str:
        return self._mode

    @property
    def last_error(self) -> Optional[str]:
        return self._last_error

    def get_db(self) -> Any:
        if self._db is None:
            self.connect()
        if self._db is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=self._last_error
                or "Firebase Firestore unavailable. Configure Firestore Rules or serviceAccountKey.json.",
            )
        return self._db


db_manager = FirebaseManager()


def get_database() -> Any:
    return db_manager.get_db()
