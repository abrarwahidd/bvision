#import library 
import asyncio
import os
import time
from contextlib import asynccontextmanager

import cv2
import joblib
import mediapipe as mp
import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from starlette.websockets import WebSocketState

# Konfigurasi
MODEL_PATH = "models/model_new.pkl"
SCALER_PATH = "models/scaler_new.pkl"
NUM_FEATURES = 84  # 2 tangan * 21 landmark * 2 koordinat (x, y)


def load_artifact(path: str):
    if not os.path.exists(path):
        raise RuntimeError(f"File model/scaler tidak ditemukan di: {path}")
    return joblib.load(path)


class SignLanguageSession:
    """
    Satu objek per koneksi WebSocket.
    Model & scaler dibagi pakai dari memori global (hemat RAM),
    sedangkan MediaPipe Hands dibuat eksklusif untuk klien ini (aman dari bentrok state).
    """

    def __init__(self, model, scaler):
        self.model = model
        self.scaler = scaler
        self.hands = mp.solutions.hands.Hands(
            static_image_mode=False,
            max_num_hands=2,
            min_detection_confidence=0.5,
            min_tracking_confidence=0.5,
        )

    def decode_and_detect(self, image_bytes: bytes):
        nparr = np.frombuffer(image_bytes, np.uint8)
        frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        if frame is None:
            return None

        frame_rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        return self.hands.process(frame_rgb)

    def extract_features(self, results) -> list[float] | None:
        if not results or not results.multi_hand_landmarks:
            return None

        all_landmarks = []
        for hand_landmarks in results.multi_hand_landmarks:
            for lm in hand_landmarks.landmark:
                all_landmarks.extend([lm.x, lm.y])

        # Pastikan panjang fitur tepat 84 (potong jika berlebih, padding 0.0 jika kurang)
        all_landmarks = all_landmarks[:NUM_FEATURES]
        if len(all_landmarks) < NUM_FEATURES:
            all_landmarks.extend([0.0] * (NUM_FEATURES - len(all_landmarks)))

        return all_landmarks

    def predict(self, image_bytes: bytes) -> dict:
        start_time = time.perf_counter()
        results = self.decode_and_detect(image_bytes)

        if results is None:
            return {
                "status": "ERROR",
                "prediksi": "Frame Rusak",
                "confidence": 0.0,
                "waktu_proses_ms": round((time.perf_counter() - start_time) * 1000, 1),
            }

        features = self.extract_features(results)
        if features is None:
            return {
                "status": "NO_HAND",
                "prediksi": "Tidak Terdeteksi",
                "confidence": 0.0,
                "waktu_proses_ms": round((time.perf_counter() - start_time) * 1000, 1),
            }

        features_np = np.array(features, dtype=np.float32).reshape(1, -1)
        scaled_data = self.scaler.transform(features_np)
        prediction = str(self.model.predict(scaled_data)[0])

        # Ambil probabilitas tertinggi jika model mendukung predict_proba
        confidence = None
        if hasattr(self.model, "predict_proba"):
            proba = self.model.predict_proba(scaled_data)[0]
            confidence = round(float(np.max(proba)), 3)

        durasi_ms = round((time.perf_counter() - start_time) * 1000, 1)
        return {
            "status": "OK",
            "prediksi": prediction,
            "confidence": confidence,
            "waktu_proses_ms": durasi_ms,
        }

    def close(self):
        """Wajib dipanggil saat klien putus untuk melepas memori C++ MediaPipe."""
        self.hands.close()


# Lifespan: muat model & scaler sekali saat server start, bersihkan saat shutdown
@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.model = load_artifact(MODEL_PATH)
    app.state.scaler = load_artifact(SCALER_PATH)
    print("Model dan scaler berhasil dimuat.")
    yield
    print("Server dimatikan.")


app = FastAPI(title="Sign Language Real-Time API", lifespan=lifespan)

allowed_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "*").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check():
    return {"status": "online", "endpoint_ws": "/ws"}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    print("Frontend terhubung.")

    # Buat sesi khusus klien ini dengan model & scaler yang sudah dimuat di app.state
    session = SignLanguageSession(
        model=websocket.app.state.model,
        scaler=websocket.app.state.scaler,
    )

    try:
        while True:
            image_bytes = await websocket.receive_bytes()
            hasil = await asyncio.to_thread(session.predict, image_bytes)
            await websocket.send_json(hasil)

    except WebSocketDisconnect:
        print("Klien memutus koneksi.")
    except Exception as e:
        print(f"Terjadi error: {e}")
    finally:
        session.close()
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.close()

            

#for running : uvicorn main:app --host 0.0.0.0 --port 8000
