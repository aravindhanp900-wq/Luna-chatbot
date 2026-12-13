from pathlib import Path
from typing import Annotated, Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status

from database.firebase_db import get_database
from models.schemas import UploadedFileResponse
from services.file_service import file_service
from utils.auth import get_current_user

router = APIRouter(prefix="/files", tags=["Files"])


@router.post(
    "/upload",
    response_model=UploadedFileResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_file(
    file: UploadFile = File(...),
    conversation_id: Annotated[Optional[str], Form()] = None,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> UploadedFileResponse:
    conv_id = conversation_id.strip() if isinstance(conversation_id, str) and conversation_id.strip() else None
    saved = await file_service.save_upload(
        db, current_user["id"], file, conversation_id=conv_id
    )
    return UploadedFileResponse(**saved)


@router.get("", response_model=List[UploadedFileResponse])
def list_files(
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> List[UploadedFileResponse]:
    items = file_service.list_user_files(db, current_user["id"])
    return [UploadedFileResponse(**item) for item in items]


@router.get(
    "/conversation/{conversation_id}",
    response_model=List[UploadedFileResponse],
)
def list_conversation_files(
    conversation_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> List[UploadedFileResponse]:
    items = file_service.list_conversation_files(
        db, current_user["id"], conversation_id
    )
    return [UploadedFileResponse(**item) for item in items]


@router.get("/{file_id}", response_model=UploadedFileResponse)
def get_file_metadata(
    file_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> UploadedFileResponse:
    doc = file_service.get_user_file_doc(db, current_user["id"], file_id)
    return UploadedFileResponse(**file_service.serialize_file(doc))


@router.get("/{file_id}/content")
def get_file_content(
    file_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> Response:
    doc = file_service.get_user_file_doc(db, current_user["id"], file_id)
    stored_path = doc.get("stored_path")
    if not stored_path or not Path(stored_path).exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Stored file content no longer exists.",
        )
    data = Path(stored_path).read_bytes()
    return Response(
        content=data,
        media_type=doc.get("content_type") or "application/octet-stream",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'inline; filename="{doc.get("filename", "file")}"',
        },
    )


@router.delete("/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_file(
    file_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> None:
    file_service.delete_file(db, current_user["id"], file_id)
