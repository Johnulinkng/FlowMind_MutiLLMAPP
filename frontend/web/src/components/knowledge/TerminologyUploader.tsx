"use client";

import React, { useState, useRef } from "react";
import { UploadCloud, CheckCircle, AlertTriangle, Loader2 } from "lucide-react";
import styles from "./uploader.module.css";

export default function TerminologyUploader({ onSuccess }: { onSuccess?: () => void }) {
  const [isHovering, setIsHovering] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<"idle" | "success" | "error">("idle");
  const [message, setMessage] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (file: File) => {
    if (!file.name.endsWith(".xlsx") && !file.name.endsWith(".csv")) {
      setStatus("error");
      setMessage("Only .xlsx or .csv files are accepted");
      return;
    }

    setLoading(true);
    setStatus("idle");

    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve((reader.result?.toString() || "").split(",")[1] || "");
        reader.onerror = error => reject(error);
      });

      const res = await fetch("/api/v1/terminology/import", {
        method: "POST",
        credentials: "include",          // cookie-based auth — no localStorage
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base64Content: base64 }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Upload failed");
      }

      const data = await res.json();
      setStatus("success");
      setMessage(`Imported ${data.insertedCount} terms successfully`);
      onSuccess?.();
      setTimeout(() => setStatus("idle"), 4000);
    } catch (err: any) {
      setStatus("error");
      setMessage(err.message || "Unknown upload error");
    } finally {
      setLoading(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsHovering(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  };

  return (
    <div
      className={`${styles.uploadBox} ${isHovering ? styles.dragOver : ""}`}
      onDragOver={(e) => { e.preventDefault(); setIsHovering(true); }}
      onDragLeave={(e) => { e.preventDefault(); setIsHovering(false); }}
      onDrop={onDrop}
      onClick={() => fileInputRef.current?.click()}
    >
      <input
        type="file"
        accept=".xlsx,.csv"
        hidden
        ref={fileInputRef}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFile(file);
        }}
      />

      {loading ? (
        <>
          <Loader2 className={styles.spin} size={16} />
          <span>Parsing and ingesting into knowledge base...</span>
        </>
      ) : status === "success" ? (
        <>
          <CheckCircle className={styles.iconSuccess} size={16} />
          <span className={styles.textSuccess}>{message}</span>
        </>
      ) : status === "error" ? (
        <>
          <AlertTriangle className={styles.iconError} size={16} />
          <span className={styles.textError}>{message}</span>
        </>
      ) : (
        <>
          <UploadCloud size={18} className={styles.iconNormal} />
          <span>Drag or click to import terminology dictionary (.xlsx)</span>
        </>
      )}
    </div>
  );
}
