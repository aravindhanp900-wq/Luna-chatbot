import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Dict

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from config import get_settings
from database.firebase_db import db_manager
from routers import auth, chat, files, system_control, voice
from services.gemini_service import gemini_service


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Ensure fresh settings are loaded before Firebase initialization
    get_settings()
    db_manager.connect()
    threading.Thread(target=gemini_service.warm_up, daemon=True).start()
    yield
    db_manager.close()


initial_settings = get_settings()

app = FastAPI(
    title=initial_settings.APP_NAME,
    version=initial_settings.APP_VERSION,
    description="Futuristic personal AI assistant backend powered by Google Gemini and Firebase Firestore.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=initial_settings.cors_origins_list,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api")
app.include_router(chat.router, prefix="/api")
app.include_router(files.router, prefix="/api")
app.include_router(voice.router, prefix="/api")
app.include_router(system_control.router, prefix="/api")


@app.get("/", tags=["System"])
def root() -> Dict[str, str]:
    settings = get_settings()
    return {
        "service": settings.APP_NAME,
        "tagline": settings.APP_TAGLINE,
        "environment": settings.ENVIRONMENT,
        "version": settings.APP_VERSION,
        "status": "online",
        "database_provider": "Firebase Firestore",
        "health": "/api/health",
        "docs": "/docs",
    }


@app.get("/api/health", tags=["System"])
def health_check() -> Dict[str, object]:
    settings = get_settings()
    gemini_configured, gemini_config_err = gemini_service.check_configuration()
    with ThreadPoolExecutor(max_workers=2) as pool:
        db_future = pool.submit(db_manager.ping)
        gem_future = pool.submit(gemini_service.verify_connection)
        db_connected = db_future.result()
        gemini_connected, gemini_conn_err = gem_future.result()

    return {
        "status": "online" if (db_connected and gemini_connected) else "degraded",
        "service": settings.APP_NAME,
        "tagline": settings.APP_TAGLINE,
        "environment": settings.ENVIRONMENT,
        "version": settings.APP_VERSION,
        "database_provider": "Firebase Firestore",
        "database_mode": db_manager.mode,
        "firebase_project_id": settings.FIREBASE_PROJECT_ID,
        "database_connected": db_connected,
        "database_error": None if db_connected else db_manager.last_error,
        "gemini_configured": gemini_configured,
        "gemini_connected": gemini_connected,
        "gemini_error": gemini_config_err or gemini_conn_err,
        "gemini_model": settings.GEMINI_MODEL,
        "gemini_live_model": settings.GEMINI_LIVE_MODEL,
    }
