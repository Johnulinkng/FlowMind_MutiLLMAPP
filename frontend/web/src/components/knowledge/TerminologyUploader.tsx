"use client";

import React, { useState, useRef } from "react";
import { UploadCloud, CheckCircle, AlertTriangle, Loader2 } from "lucide-react";
import styles from "./uploader.module.css";

export default function TerminologyUploader() {
  const [isHovering, setIsHovering] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<"idle" | "success" | "error">("idle");
  const [message, setMessage] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (file: File) => {
    if (!file.name.endsWith(".xlsx") && !file.name.endsWith(".csv")) {
      setStatus("error");
      setMessage("仅支持 .xlsx 或 .csv 格式");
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

      const token = localStorage.getItem("token") || "";
      const res = await fetch("/api/v1/terminology/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ base64Content: base64 })
      });

      if (!res.ok) throw new Error("Upload Failed");

      const data = await res.json();
      setStatus("success");
      setMessage(`成功导入 ${data.insertedCount} 条术语`);
      
      // Auto reset
      setTimeout(() => setStatus("idle"), 4000);
    } catch (err: any) {
      setStatus("error");
      setMessage(err.message || "未知上传错误");
    } finally {
      setLoading(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsHovering(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0] as File;
      if (file) handleFile(file);
    }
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
        <React.Fragment>
          <Loader2 className={styles.spin} size={16} />
          <span>正在解码并安全入库...</span>
        </React.Fragment>
      ) : status === "success" ? (
        <React.Fragment>
          <CheckCircle className={styles.iconSuccess} size={16} />
          <span className={styles.textSuccess}>{message}</span>
        </React.Fragment>
      ) : status === "error" ? (
        <React.Fragment>
          <AlertTriangle className={styles.iconError} size={16} />
          <span className={styles.textError}>{message}</span>
        </React.Fragment>
      ) : (
        <React.Fragment>
          <UploadCloud size={18} className={styles.iconNormal} />
          <span>拖拽或点击上传机构字典 (.xlsx)</span>
        </React.Fragment>
      )}
    </div>
  );
}
