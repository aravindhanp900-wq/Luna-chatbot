# LUNA AI — Personal AI Assistant

A futuristic, full-stack personal AI assistant (**LUNA AI**), featuring a **Three.js / React Three Fiber** holographic 3D orb, **Web Speech API** + Smart Auto-Detect voice interaction (with **Gemini Live API** WebSocket architecture), **Google Gemini** streaming intelligence, **JWT + bcrypt** authentication, **Firebase Firestore** conversation history, universal multimodal file analysis, and **English + Tamil (தமிழ்)** support.

---

## Project Structure

```text
.
├── .env.example
├── README.md
├── backend/
│   ├── .env.example
│   ├── requirements.txt
│   ├── main.py
│   ├── config.py
│   ├── database/
│   │   └── firebase_db.py
│   ├── models/
│   │   └── schemas.py
│   ├── routers/
│   │   ├── auth.py
│   │   ├── chat.py
│   │   ├── files.py
│   │   └── voice.py
│   ├── services/
│   │   ├── chat_service.py
│   │   ├── file_service.py
│   │   ├── gemini_service.py
│   │   └── voice_service.py
│   ├── utils/
│   │   └── auth.py
│   └── tests/
│       └── test_api.py
└── frontend/
    ├── .env.example
    ├── package.json
    ├── index.html
    ├── vite.config.ts
    ├── tailwind.config.js
    └── src/
        ├── App.tsx
        ├── main.tsx
        ├── index.css
        ├── types/
        ├── lib/
        ├── services/
        │   ├── api.ts
        │   └── voiceLive.ts
        ├── hooks/
        │   ├── useAuth.tsx
        │   └── useVoiceAssistant.ts
        ├── components/
        │   ├── ui/
        │   ├── three/JarvisOrb.tsx
        │   ├── voice/AudioWaveform.tsx
        │   ├── chat/ChatPanel.tsx
        │   ├── chat/MarkdownMessage.tsx
        │   ├── layout/Sidebar.tsx
        │   └── profile/ProfileModal.tsx
        └── pages/
            ├── AuthPage.tsx
            └── DashboardPage.tsx
```

---

## Environment Setup

1. **Backend environment (`backend/.env`)**:
   Copy `backend/.env.example` to `backend/.env` and fill in your credentials:
   - `GEMINI_API_KEY`: Your Google Gemini API key (never exposed to frontend).
   - `FIREBASE_API_KEY` & `FIREBASE_PROJECT_ID`: Your Firebase project config (`chatbot-cb242`), plus optional `backend/serviceAccountKey.json` for `firebase-admin`.
   - `JWT_SECRET_KEY`: A long random secret (`python -c "import secrets; print(secrets.token_hex(32))"`).

2. **Frontend environment (`frontend/.env`)** *(optional for custom API URL)*:
   Copy `frontend/.env.example` to `frontend/.env` (Vite already proxies `/api` to `http://localhost:8000` in dev mode).

---

## Running the Application

### 1. Backend (FastAPI + Python)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

- API Docs (Swagger): `http://localhost:8000/docs`
- Health Check: `http://localhost:8000/api/health`

### 2. Frontend (React + TypeScript + Vite)

```powershell
cd frontend
npm install
npm run dev
```

- Open `http://localhost:5173` in Chrome or Edge (recommended for full Web Speech API support).

---

## Running Backend Tests

```powershell
python -m pytest backend/tests/test_api.py -v
```
