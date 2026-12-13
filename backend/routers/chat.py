import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse

from database.firebase_db import get_database
from models.schemas import (
    ChatCompletionRequest,
    ConversationCreateRequest,
    ConversationDetail,
    ConversationRenameRequest,
    ConversationSummary,
)
from services.chat_service import chat_service
from services.file_service import file_service
from services.gemini_service import gemini_service
from utils.auth import get_current_user

router = APIRouter(prefix="/chat", tags=["Chat & Conversations"])


@router.get("/conversations", response_model=List[ConversationSummary])
def list_conversations(
    search: Optional[str] = Query(default=None, max_length=120),
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> List[ConversationSummary]:
    items = chat_service.list_conversations(db, current_user["id"], search=search)
    return [ConversationSummary(**item) for item in items]


@router.post(
    "/conversations",
    response_model=ConversationDetail,
    status_code=status.HTTP_201_CREATED,
)
def create_conversation(
    payload: ConversationCreateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> ConversationDetail:
    created = chat_service.create_conversation(
        db,
        user_id=current_user["id"],
        title=payload.title,
        language=payload.language,
    )
    return ConversationDetail(**created)


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
def get_conversation(
    conversation_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> ConversationDetail:
    conv = chat_service.get_conversation(db, current_user["id"], conversation_id)
    return ConversationDetail(**conv)


@router.patch("/conversations/{conversation_id}", response_model=ConversationSummary)
def rename_conversation(
    conversation_id: str,
    payload: ConversationRenameRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> ConversationSummary:
    updated = chat_service.rename_conversation(
        db, current_user["id"], conversation_id, payload.title
    )
    return ConversationSummary(**updated)


@router.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_conversation(
    conversation_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> None:
    chat_service.delete_conversation(db, current_user["id"], conversation_id)


@router.post("/conversations/{conversation_id}/clear", response_model=ConversationDetail)
def clear_conversation(
    conversation_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> ConversationDetail:
    cleared = chat_service.clear_conversation(db, current_user["id"], conversation_id)
    return ConversationDetail(**cleared)


@router.post("/completions")
def chat_completion(
    payload: ChatCompletionRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
):
    user_id = current_user["id"]
    user_name = current_user.get("full_name", "Sir")

    # Resolve or create conversation
    is_new_conversation = False
    if payload.conversation_id:
        conv_doc = chat_service.get_conversation_doc(
            db, user_id, payload.conversation_id
        )
        conversation_id = str(conv_doc["_id"])
        existing_messages = conv_doc.get("messages", [])
    else:
        created = chat_service.create_conversation(
            db, user_id=user_id, language=payload.language
        )
        conversation_id = created["id"]
        existing_messages = []
        is_new_conversation = True
        conv_doc = {
            "_id": conversation_id,
            "user_id": user_id,
            "title": created["title"],
            "language": payload.language,
            "messages": [],
            "created_at": created["created_at"],
            "updated_at": created["updated_at"],
        }

    attachments = file_service.get_user_files_by_ids(
        db, user_id, payload.attachment_ids
    )
    if payload.attachment_ids:
        file_service.attach_files_to_conversation(
            db, user_id, payload.attachment_ids, conversation_id
        )

    replace_from_index: Optional[int] = None
    if payload.regenerate:
        # Remove trailing assistant turn (if present) and re-run using last user message
        history_for_model = list(existing_messages)
        if history_for_model and history_for_model[-1].get("role") == "assistant":
            history_for_model = history_for_model[:-1]
        if not history_for_model or history_for_model[-1].get("role") != "user":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No previous user prompt found to regenerate.",
            )
        prompt_text = history_for_model[-1]["content"]
        prior_history = history_for_model[:-1]
        if not attachments:
            prior_file_ids = [
                a["file_id"]
                for a in history_for_model[-1].get("attachments", [])
                if a.get("file_id")
            ]
            if prior_file_ids:
                attachments = file_service.get_user_files_by_ids(db, user_id, prior_file_ids)
        user_msg_doc = None
        new_title = None
    elif payload.edit_message_id:
        edit_idx = next(
            (
                i
                for i, m in enumerate(existing_messages)
                if str(m.get("id")) == payload.edit_message_id and m.get("role") == "user"
            ),
            None,
        )
        if edit_idx is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Target user message to edit was not found in this conversation.",
            )
        replace_from_index = edit_idx
        prompt_text = payload.message.strip()
        prior_history = existing_messages[:edit_idx]
        user_msg_doc = chat_service.build_message(
            role="user",
            content=prompt_text,
            language=payload.language,
            attachments=attachments,
        )
        new_title = (
            gemini_service.suggest_title(prompt_text, payload.language)
            if edit_idx == 0
            else None
        )
    else:
        prompt_text = payload.message.strip()
        prior_history = existing_messages
        user_msg_doc = chat_service.build_message(
            role="user",
            content=prompt_text,
            language=payload.language,
            attachments=attachments,
        )
        new_title = (
            gemini_service.suggest_title(prompt_text, payload.language)
            if (is_new_conversation or len(existing_messages) == 0)
            else None
        )

    if not payload.stream:
        full_reply = gemini_service.generate_response(
            history_messages=prior_history,
            user_message=prompt_text,
            language=payload.language,
            user_name=user_name,
            attachments=attachments,
        )
        assistant_msg_doc = chat_service.build_message(
            role="assistant",
            content=full_reply,
            language=payload.language,
        )
        chat_service.save_turn(
            db=db,
            user_id=user_id,
            conversation_id=conversation_id,
            user_msg=user_msg_doc,
            assistant_msg=assistant_msg_doc,
            language=payload.language,
            new_title=new_title,
            replace_last_assistant=payload.regenerate,
            existing_doc=conv_doc,
            replace_from_index=replace_from_index,
        )
        return {
            "conversation_id": conversation_id,
            "title": new_title,
            "user_message": user_msg_doc,
            "assistant_message": assistant_msg_doc,
        }

    def event_stream():
        meta_payload = {
            "type": "meta",
            "conversation_id": conversation_id,
            "title": new_title,
            "user_message_id": user_msg_doc["id"] if user_msg_doc else None,
        }
        yield f"data: {json.dumps(meta_payload, default=str)}\n\n"

        collected_chunks: List[str] = []
        try:
            for delta in gemini_service.generate_stream(
                history_messages=prior_history,
                user_message=prompt_text,
                language=payload.language,
                user_name=user_name,
                attachments=attachments,
            ):
                collected_chunks.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'text': delta})}\n\n"

            full_reply = "".join(collected_chunks).strip()
            assistant_msg_doc = chat_service.build_message(
                role="assistant",
                content=full_reply or "I have processed your request.",
                language=payload.language,
            )
            chat_service.save_turn(
                db=db,
                user_id=user_id,
                conversation_id=conversation_id,
                user_msg=user_msg_doc,
                assistant_msg=assistant_msg_doc,
                language=payload.language,
                new_title=new_title,
                replace_last_assistant=payload.regenerate,
                existing_doc=conv_doc,
                replace_from_index=replace_from_index,
            )
            done_payload = {
                "type": "done",
                "conversation_id": conversation_id,
                "title": new_title,
                "user_message": user_msg_doc,
                "assistant_message": assistant_msg_doc,
            }
            yield f"data: {json.dumps(done_payload, default=str)}\n\n"
        except HTTPException as exc:
            yield f"data: {json.dumps({'type': 'error', 'detail': exc.detail})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'detail': str(exc)})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
