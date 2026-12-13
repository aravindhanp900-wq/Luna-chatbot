from typing import Any, Dict

from fastapi import APIRouter, Depends

from database.firebase_db import get_database
from models.schemas import (
    SystemCapabilitiesResponse,
    SystemExecuteRequest,
    SystemExecuteResponse,
)
from services.system_service import system_service
from utils.auth import get_current_user

router = APIRouter(prefix="/system", tags=["Host System Access"])


@router.get("/capabilities", response_model=SystemCapabilitiesResponse)
def get_system_capabilities(
    current_user: Dict[str, Any] = Depends(get_current_user),
) -> SystemCapabilitiesResponse:
    _ = current_user
    return system_service.get_capabilities()


@router.post("/execute", response_model=SystemExecuteResponse)
def execute_system_command(
    payload: SystemExecuteRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> SystemExecuteResponse:
    return system_service.execute_command(
        req=payload,
        db=db,
        user_id=current_user["id"],
    )
