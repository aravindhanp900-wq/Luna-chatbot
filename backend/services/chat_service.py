import re
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status

from models.schemas import LanguageCode


class ChatService:
    """Manages user-scoped conversations and messages in Firebase Firestore."""

    def __init__(self) -> None:
        self._summary_cache_lock = threading.Lock()
        self._summary_cache: Dict[Tuple[int, str], Tuple[float, List[Dict[str, Any]]]] = {}
        self._summary_cache_ttl = 20.0

    def invalidate_user_conversations(self, db: Any, user_id: str) -> None:
        with self._summary_cache_lock:
            self._summary_cache.pop((id(db), user_id), None)

    @staticmethod
    def _parse_object_id(value: str, label: str = "conversation") -> str:
        cleaned = (value or "").strip()
        if not cleaned or "/" in cleaned:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid {label} identifier.",
            )
        return cleaned

    @staticmethod
    def serialize_summary(doc: Dict[str, Any]) -> Dict[str, Any]:
        messages = doc.get("messages", [])
        last_preview = ""
        if messages:
            last_content = messages[-1].get("content", "")
            last_preview = (
                (last_content[:90] + "...") if len(last_content) > 90 else last_content
            )
        return {
            "id": str(doc["_id"]),
            "title": doc.get("title", "New Conversation"),
            "language": doc.get("language", "en"),
            "message_count": len(messages),
            "last_message_preview": last_preview,
            "created_at": doc["created_at"],
            "updated_at": doc["updated_at"],
        }

    @staticmethod
    def serialize_detail(doc: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": str(doc["_id"]),
            "title": doc.get("title", "New Conversation"),
            "language": doc.get("language", "en"),
            "messages": doc.get("messages", []),
            "created_at": doc["created_at"],
            "updated_at": doc["updated_at"],
        }

    def create_conversation(
        self,
        db: Any,
        user_id: str,
        title: Optional[str] = None,
        language: LanguageCode = "en",
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc)
        doc = {
            "user_id": user_id,
            "title": (title or "New LUNA Session").strip(),
            "language": language,
            "messages": [],
            "created_at": now,
            "updated_at": now,
        }
        result = db["conversations"].insert_one(doc)
        doc["_id"] = result.inserted_id
        self.invalidate_user_conversations(db, user_id)
        return self.serialize_detail(doc)

    def list_conversations(
        self, db: Any, user_id: str, search: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        has_search = bool(search and search.strip())
        cache_key = (id(db), user_id)
        now = time.monotonic()

        if not has_search:
            with self._summary_cache_lock:
                cached = self._summary_cache.get(cache_key)
                if cached and cached[0] > now:
                    return [dict(item) for item in cached[1]]

        query: Dict[str, Any] = {"user_id": user_id}
        if has_search:
            escaped = re.escape(search.strip())  # type: ignore[union-attr]
            regex = {"$regex": escaped, "$options": "i"}
            query["$or"] = [
                {"title": regex},
                {"messages.content": regex},
            ]
        docs = db["conversations"].find(query).sort("updated_at", -1).limit(100)
        summaries = [self.serialize_summary(d) for d in docs]

        if not has_search:
            with self._summary_cache_lock:
                if len(self._summary_cache) > 256:
                    self._summary_cache.clear()
                self._summary_cache[cache_key] = (
                    now + self._summary_cache_ttl,
                    [dict(item) for item in summaries],
                )
        return summaries

    def get_conversation_doc(
        self, db: Any, user_id: str, conversation_id: str
    ) -> Dict[str, Any]:
        oid = self._parse_object_id(conversation_id)
        doc = db["conversations"].find_one({"_id": oid, "user_id": user_id})
        if not doc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Conversation not found.",
            )
        return doc

    def get_conversation(
        self, db: Any, user_id: str, conversation_id: str
    ) -> Dict[str, Any]:
        doc = self.get_conversation_doc(db, user_id, conversation_id)
        return self.serialize_detail(doc)

    def rename_conversation(
        self, db: Any, user_id: str, conversation_id: str, title: str
    ) -> Dict[str, Any]:
        oid = self._parse_object_id(conversation_id)
        now = datetime.now(timezone.utc)
        result = db["conversations"].find_one_and_update(
            {"_id": oid, "user_id": user_id},
            {"$set": {"title": title.strip(), "updated_at": now}},
            return_document=True,
        )
        if not result:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Conversation not found.",
            )
        self.invalidate_user_conversations(db, user_id)
        return self.serialize_summary(result)

    def delete_conversation(
        self, db: Any, user_id: str, conversation_id: str
    ) -> None:
        oid = self._parse_object_id(conversation_id)
        res = db["conversations"].delete_one({"_id": oid, "user_id": user_id})
        if res.deleted_count == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Conversation not found.",
            )
        self.invalidate_user_conversations(db, user_id)

    def clear_conversation(
        self, db: Any, user_id: str, conversation_id: str
    ) -> Dict[str, Any]:
        oid = self._parse_object_id(conversation_id)
        now = datetime.now(timezone.utc)
        result = db["conversations"].find_one_and_update(
            {"_id": oid, "user_id": user_id},
            {"$set": {"messages": [], "updated_at": now}},
            return_document=True,
        )
        if not result:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Conversation not found.",
            )
        self.invalidate_user_conversations(db, user_id)
        return self.serialize_detail(result)

    def build_message(
        self,
        role: str,
        content: str,
        language: LanguageCode = "en",
        attachments: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        return {
            "id": uuid.uuid4().hex,
            "role": role,
            "content": content,
            "language": language,
            "attachments": [
                {
                    "file_id": str(a.get("_id") or a.get("id")),
                    "filename": a["filename"],
                    "content_type": a["content_type"],
                    "file_category": a["file_category"],
                }
                for a in (attachments or [])
            ],
            "created_at": datetime.now(timezone.utc),
        }

    def save_turn(
        self,
        db: Any,
        user_id: str,
        conversation_id: str,
        user_msg: Optional[Dict[str, Any]],
        assistant_msg: Dict[str, Any],
        language: LanguageCode,
        new_title: Optional[str] = None,
        replace_last_assistant: bool = False,
        existing_doc: Optional[Dict[str, Any]] = None,
        replace_from_index: Optional[int] = None,
    ) -> None:
        oid = self._parse_object_id(conversation_id)
        now = datetime.now(timezone.utc)
        col = db["conversations"]

        if replace_from_index is not None:
            doc = existing_doc or self.get_conversation_doc(db, user_id, conversation_id)
            prefix = list(doc.get("messages", []))[:replace_from_index]
            to_push = [m for m in (user_msg, assistant_msg) if m is not None]
            new_messages = prefix + to_push
            if hasattr(col, "save_doc_direct"):
                updated = dict(doc)
                updated["messages"] = new_messages
                updated["language"] = language
                updated["updated_at"] = now
                if new_title:
                    updated["title"] = new_title
                col.save_doc_direct(oid, updated)
            else:
                set_fields: Dict[str, Any] = {
                    "messages": new_messages,
                    "language": language,
                    "updated_at": now,
                }
                if new_title:
                    set_fields["title"] = new_title
                col.update_one({"_id": oid, "user_id": user_id}, {"$set": set_fields})
            self.invalidate_user_conversations(db, user_id)
            return

        if replace_last_assistant:
            doc = existing_doc or self.get_conversation_doc(db, user_id, conversation_id)
            messages = list(doc.get("messages", []))
            if messages and messages[-1].get("role") == "assistant":
                messages[-1] = assistant_msg
            else:
                messages.append(assistant_msg)
            if hasattr(col, "save_doc_direct"):
                updated = dict(doc)
                updated["messages"] = messages
                updated["language"] = language
                updated["updated_at"] = now
                col.save_doc_direct(oid, updated)
            else:
                col.update_one(
                    {"_id": oid, "user_id": user_id},
                    {
                        "$set": {
                            "messages": messages,
                            "language": language,
                            "updated_at": now,
                        }
                    },
                )
            self.invalidate_user_conversations(db, user_id)
            return

        to_push = [m for m in (user_msg, assistant_msg) if m is not None]
        if existing_doc is not None and hasattr(col, "save_doc_direct"):
            updated = dict(existing_doc)
            updated["messages"] = list(existing_doc.get("messages", [])) + to_push
            updated["language"] = language
            updated["updated_at"] = now
            if new_title:
                updated["title"] = new_title
            col.save_doc_direct(oid, updated)
            self.invalidate_user_conversations(db, user_id)
            return

        update_doc: Dict[str, Any] = {
            "$push": {"messages": {"$each": to_push}},
            "$set": {"language": language, "updated_at": now},
        }
        if new_title:
            update_doc["$set"]["title"] = new_title
        col.update_one({"_id": oid, "user_id": user_id}, update_doc)
        self.invalidate_user_conversations(db, user_id)


chat_service = ChatService()
