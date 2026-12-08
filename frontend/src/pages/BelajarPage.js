// src/pages/BelajarPage.js
import React, { useState, useRef, useEffect, useCallback } from "react";
import useWindowSize from "../hooks/useWindowSize";
import "./BelajarPage.css";
import VideoDisplay from "../components/VIdeoDisplay";
import Controls from "../components/Controls";
import Tabs from "../components/Tabs";
import FreeDetectPane from "../components/FreeDetectPane";
import ExamPane from "../components/ExamPane";
import DictionaryPane from "../components/DictionaryPane";
import InstructionModal from "../components/InstructionModal";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

function BelajarPage() {
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [prediction, setPrediction] = useState("-");
  const [activePane, setActivePane] = useState("free-detect");
  const [currentInstructionChar, setCurrentInstructionChar] = useState("?");
  const [feedback, setFeedback] = useState({
    message: "Menunggu jawaban...",
    className: "feedback-text",
  });
  const [showInstructions, setShowInstructions] = useState(false);

  const videoRef = useRef(null);
  const socketRef = useRef(null);
  const streamRef = useRef(null);
  const intervalRef = useRef(null);
  const nextQuestionTimerRef = useRef(null);
  const isProcessingRef = useRef(false);
  const canvasRef = useRef(document.createElement("canvas"));
  const latestState = useRef({});
  latestState.current = { activePane, currentInstructionChar, feedback };

  const { width } = useWindowSize();
  const isMobile = width <= 768;

  // --- Fungsi-fungsi ---
  const resetExamState = () => {
    setCurrentInstructionChar("?");
    setFeedback({ message: "Menunggu jawaban...", className: "feedback-text" });
  };

  const generateNewQuestion = () => {
    if (nextQuestionTimerRef.current) {
      clearTimeout(nextQuestionTimerRef.current);
    }

    const prevChar = latestState.current.currentInstructionChar;
    let newChar = prevChar;
    while (newChar === prevChar) {
      newChar = ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    }

    setCurrentInstructionChar(newChar);
    setFeedback({ message: "Menunggu jawaban...", className: "feedback-text" });
  };

  const checkAnswer = (predictedChar, currentInstruction, currentFeedback) => {
    const instruction =
      currentInstruction || latestState.current.currentInstructionChar;
    const feedbackState = currentFeedback || latestState.current.feedback;

    if (feedbackState.className === "feedback-text correct") return;
    if (!instruction || instruction === "?") return;

    if (predictedChar === "Tidak Terdeteksi") {
      if (feedbackState.message !== "Menunggu jawaban...") {
        setFeedback({
          message: "Menunggu jawaban...",
          className: "feedback-text",
        });
      }
      return;
    }

    if (predictedChar.toUpperCase() === instruction.toUpperCase()) {
      setFeedback({ message: "Benar!", className: "feedback-text correct" });
      nextQuestionTimerRef.current = setTimeout(() => {
        generateNewQuestion();
      }, 1000);
    } else {
      setFeedback({
        message: `Salah (terdeteksi: ${predictedChar}), coba lagi.`,
        className: "feedback-text incorrect",
      });
    }
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraOn(false);
    isProcessingRef.current = false;

    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (socketRef.current) {
      socketRef.current.close();
      socketRef.current = null;
    }
    if (nextQuestionTimerRef.current) {
      clearTimeout(nextQuestionTimerRef.current);
      nextQuestionTimerRef.current = null;
    }

    setPrediction("-");
    resetExamState();
  }, []);

  const sendFrame = () => {
    if (
      isProcessingRef.current ||
      !socketRef.current ||
      socketRef.current.readyState !== WebSocket.OPEN ||
      !videoRef.current ||
      videoRef.current.paused ||
      videoRef.current.ended ||
      videoRef.current.readyState < 3
    ) {
      return;
    }

    const canvas = canvasRef.current;
    const targetWidth = 320;
    const aspectRatio =
      videoRef.current.videoHeight / videoRef.current.videoWidth || 0.75;
    canvas.width = targetWidth;
    canvas.height = Math.round(targetWidth * aspectRatio);

    const context = canvas.getContext("2d");
    context.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);

    isProcessingRef.current = true;
    canvas.toBlob(
      (blob) => {
        if (
          blob &&
          socketRef.current &&
          socketRef.current.readyState === WebSocket.OPEN
        ) {
          socketRef.current.send(blob);
        } else {
          isProcessingRef.current = false;
        }
      },
      "image/jpeg",
      0.6
    );
  };

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setIsCameraOn(true);

      if (latestState.current.activePane === "exam") {
        generateNewQuestion();
      }

      const WS_URL = process.env.REACT_APP_WS_URL || "ws://localhost:8000/ws";
      socketRef.current = new WebSocket(WS_URL);

      socketRef.current.onopen = () => {
        console.log("WebSocket terhubung.");
        isProcessingRef.current = false;
        if (!intervalRef.current) {
          intervalRef.current = setInterval(sendFrame, 150);
        }
      };

      socketRef.current.onmessage = (event) => {
        isProcessingRef.current = false;
        let receivedPrediction = "Tidak Terdeteksi";

        try {
          const data = JSON.parse(event.data);
          receivedPrediction = data.prediksi || "Tidak Terdeteksi";
        } catch (err) {
          receivedPrediction = event.data;
        }

        const {
          activePane: currentPane,
          currentInstructionChar: instruction,
          feedback: currentFeedback,
        } = latestState.current;

        setPrediction(receivedPrediction);
        if (currentPane === "exam") {
          checkAnswer(receivedPrediction, instruction, currentFeedback);
        }
      };

      socketRef.current.onerror = (error) => {
        console.error("WebSocket error:", error);
        alert("Koneksi ke server gagal. Pastikan server backend berjalan.");
        stopCamera();
      };
    } catch (err) {
      console.error("Detail error:", err);
      if (err.name === "NotAllowedError" || err.name === "NotFoundError") {
        alert("Tidak dapat mengakses kamera. Pastikan Anda memberikan izin.");
      } else {
        alert(err.message || "Terjadi kesalahan saat memulai sesi.");
      }
    }
  };

  const handleTabSwitch = (pane) => {
    if (pane === "dictionary" && isCameraOn) {
      stopCamera();
    }
    setActivePane(pane);

    if (pane === "exam" && isCameraOn) {
      generateNewQuestion();
    } else if (activePane === "exam" && pane !== "exam") {
      resetExamState();
    }
  };

  // --- Hooks ---
  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (isMobile) {
      setShowInstructions(true);
    } else {
      setShowInstructions(false);
    }
  }, [isMobile]);

  const handleCloseInstructions = () => {
    setShowInstructions(false);
  };

  // --- Render ---
  if (isMobile) {
    return (
      <div
        className={`belajar-mobile-wrapper ${
          activePane === "dictionary" ? "dictionary-mode" : ""
        }`}
      >
        {showInstructions && (
          <InstructionModal onClose={handleCloseInstructions} />
        )}

        {activePane !== "dictionary" ? (
          <>
            <div className="mobile-tabs-container">
              <Tabs activePane={activePane} onTabSwitch={handleTabSwitch} />
            </div>

            <div className="mobile-controls-container">
              <Controls
                onStart={startCamera}
                onStop={stopCamera}
                isCameraOn={isCameraOn}
              />
            </div>

            <div className="mobile-display-unit">
              <div className="video-panel-mobile">
                <VideoDisplay ref={videoRef} />
              </div>
              <div className="info-pane-mobile">
                {activePane === "free-detect" && (
                  <FreeDetectPane prediction={prediction} />
                )}
                {activePane === "exam" && (
                  <ExamPane
                    instructionChar={currentInstructionChar}
                    feedback={feedback}
                    onNextQuestion={generateNewQuestion}
                    isCameraOn={isCameraOn}
                  />
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="dictionary-pane-mobile">
            <Tabs activePane={activePane} onTabSwitch={handleTabSwitch} />
            <DictionaryPane />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`belajar-workspace ${
        activePane === "dictionary" ? "dictionary-mode" : ""
      }`}
    >
      <div className="video-panel">
        <VideoDisplay ref={videoRef} />
      </div>
      <div className="control-panel">
        <div className="control-panel-header">
          <h2>Ruang Belajar Abjad Interaktif</h2>
          <p>Nyalakan kamera dan pilih mode untuk memulai sesi belajar Anda.</p>
        </div>
        <Controls
          onStart={startCamera}
          onStop={stopCamera}
          isCameraOn={isCameraOn}
        />
        <Tabs activePane={activePane} onTabSwitch={handleTabSwitch} />
        {activePane === "dictionary" && (
          <div className="dictionary-pane-desktop-wrapper">
            <DictionaryPane />
          </div>
        )}
      </div>
      {activePane !== "dictionary" && (
        <div className="info-pane">
          {activePane === "free-detect" && (
            <FreeDetectPane prediction={prediction} />
          )}
          {activePane === "exam" && (
            <ExamPane
              instructionChar={currentInstructionChar}
              feedback={feedback}
              onNextQuestion={generateNewQuestion}
              isCameraOn={isCameraOn}
            />
          )}
        </div>
      )}
    </div>
  );
}

export default BelajarPage;