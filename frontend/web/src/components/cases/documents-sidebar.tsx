"use client";

import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Loader2 } from "lucide-react";

interface AppDocument {
    id: string;
    filename: string;
    internalFilename: string;
    docType?: string;
    uploadedAt: string;
    parseStatus?: "pending" | "completed" | "failed";
    reviewStatus?: "pending" | "approved" | "rejected";
}

interface DocumentsSidebarProps {
    caseId: string | null;
    open: boolean;
    onClose: () => void;
}

export function DocumentsSidebar({ caseId, open, onClose }: DocumentsSidebarProps) {
    const [docs, setDocs] = useState<AppDocument[]>([]);
    const [loading, setLoading] = useState(false);
    
    // Dialog state
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [docToDelete, setDocToDelete] = useState<{ id: string; filename: string } | null>(null);

    useEffect(() => {
        if (!caseId || !open) return;
        const fetchDocs = async () => {
            setLoading(true);
            try {
                const res = await fetch(`/api/v1/cases/${caseId}/documents`);
                if (res.ok) {
                    setDocs(await res.json());
                }
            } catch (err) {
                console.error("Failed to load cases", err);
            } finally {
                setLoading(false);
            }
        };
        void fetchDocs();
        
        // Polling if any doc is pending parse
        const timer = setInterval(() => {
            const hasPending = docs.some(d => d.parseStatus === "pending");
            if (hasPending && open) {
                void fetchDocs();
            }
        }, 5000);
        return () => clearInterval(timer);
    }, [caseId, open]);

    const promptDelete = (docId: string, filename: string) => {
        setDocToDelete({ id: docId, filename });
        setConfirmOpen(true);
    };

    const handleDeleteConfirm = async () => {
        if (!docToDelete) return;
        const { id, filename } = docToDelete;
        setConfirmOpen(false);
        setDocToDelete(null);

        try {
            const res = await fetch(`/api/v1/cases/${caseId}/documents/${id}`, { method: "DELETE" });
            if (res.ok) {
                setDocs(prev => prev.filter(d => d.id !== id));
            }
        } catch (e) {
            console.error("Failed to delete doc", e);
        }
    };

    const handleUpdateStatus = async (docId: string, newStatus: string) => {
        try {
            const res = await fetch(`/api/v1/cases/${caseId}/documents/${docId}/status`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reviewStatus: newStatus })
            });
            if (res.ok) {
                setDocs(prev => prev.map(d => d.id === docId ? { ...d, reviewStatus: newStatus as any } : d));
            }
        } catch (e) {
            console.error("Failed to update status", e);
        }
    };

    if (!open) return null;

    return (
        <aside className="documents-sidebar">
            <div className="docs-header">
                <h3>📁 案卷文件库 ({docs.length})</h3>
                <button className="docs-close-btn" onClick={onClose}>×</button>
            </div>
            
            <div className="docs-body">
                {loading && docs.length === 0 ? (
                    <div className="docs-empty"><span className="spin">↻</span> 加载中...</div>
                ) : docs.length === 0 ? (
                    <div className="docs-empty">暂无绑定文件，请在聊天窗口上传。</div>
                ) : (
                    docs.map(doc => (
                        <div key={doc.id} className="doc-card">
                            <div className="doc-card-header">
                                <span className="doc-name" title={doc.filename}>{doc.filename}</span>
                                <button className="doc-del-btn" onClick={() => promptDelete(doc.id, doc.filename)} title="永久删除">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                                </button>
                            </div>
                            
                            <div className="doc-meta">
                                <span>类型: {doc.docType || "未知"}</span>
                                <span>状态: {doc.parseStatus === "completed" ? "解析完毕" : doc.parseStatus === "failed" ? "解析失败" : <span style={{display:'inline-flex', alignItems:'center', gap: '4px'}}><Loader2 size={12} className="spin" />排队中</span>}</span>
                            </div>

                            <div className="doc-actions">
                                <span style={{ fontSize: "0.75rem", color: "var(--ink-muted)" }}>流转审批状态:</span>
                                <div className="approval-buttons">
                                    <button 
                                        className={`btn-approve ${doc.reviewStatus === 'approved' ? 'active' : ''}`}
                                        onClick={() => handleUpdateStatus(doc.id, "approved")}
                                    >通过</button>
                                    <button 
                                        className={`btn-reject ${doc.reviewStatus === 'rejected' ? 'active' : ''}`}
                                        onClick={() => handleUpdateStatus(doc.id, "rejected")}
                                    >驳回</button>
                                </div>
                            </div>
                        </div>
                    ))
                )}
            </div>
            
            <ConfirmDialog
                isOpen={confirmOpen}
                title="删除文档确认"
                message={`您确定要永久删除文档 "${docToDelete?.filename}" 吗？此操作将级联删除其产生的草稿与缓存，且无法撤销。`}
                onConfirm={handleDeleteConfirm}
                onCancel={() => setConfirmOpen(false)}
            />

            <style>{`
                .documents-sidebar {
                    width: 300px;
                    border-left: 1px solid var(--border);
                    background: var(--bg-base);
                    display: flex;
                    flex-direction: column;
                    height: 100%;
                    overflow: hidden;
                    flex-shrink: 0;
                }
                .documents-sidebar .docs-header {
                    padding: 16px;
                    border-bottom: 1px solid var(--border);
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                }
                .documents-sidebar .docs-header h3 {
                    margin: 0;
                    font-size: 0.95rem;
                    font-weight: 600;
                    color: var(--ink);
                }
                .documents-sidebar .docs-close-btn {
                    background: none;
                    border: none;
                    font-size: 1.5rem;
                    line-height: 1;
                    color: var(--ink-faint);
                    cursor: pointer;
                }
                .documents-sidebar .docs-close-btn:hover { color: var(--red); }
                .documents-sidebar .docs-body {
                    flex: 1;
                    overflow-y: auto;
                    padding: 12px;
                    display: flex;
                    flex-direction: column;
                    gap: 12px;
                }
                .documents-sidebar .docs-empty {
                    text-align: center;
                    color: var(--ink-muted);
                    font-size: 0.85rem;
                    padding: 40px 20px;
                }
                .documents-sidebar .doc-card {
                    background: var(--bg-elevated);
                    border: 1px solid var(--border);
                    border-radius: var(--r-md);
                    padding: 12px;
                }
                .documents-sidebar .doc-card-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: flex-start;
                    margin-bottom: 8px;
                }
                .documents-sidebar .doc-name {
                    font-size: 0.85rem;
                    font-weight: 500;
                    word-break: break-all;
                    color: var(--ink);
                }
                .documents-sidebar .doc-del-btn {
                    background: none;
                    border: none;
                    color: var(--ink-faint);
                    cursor: pointer;
                    padding: 4px;
                }
                .documents-sidebar .doc-del-btn:hover {
                    color: var(--red);
                    background: var(--red-soft);
                    border-radius: 4px;
                }
                .documents-sidebar .doc-meta {
                    display: flex;
                    justify-content: space-between;
                    font-size: 0.75rem;
                    color: var(--ink-muted);
                    margin-bottom: 12px;
                }
                .documents-sidebar .doc-actions {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    border-top: 1px solid var(--border-light);
                    padding-top: 12px;
                }
                .documents-sidebar .approval-buttons {
                    display: flex;
                    gap: 8px;
                }
                .documents-sidebar .btn-approve, .documents-sidebar .btn-reject {
                    font-size: 0.75rem;
                    padding: 4px 10px;
                    border: 1px solid var(--border);
                    background: var(--bg-base);
                    border-radius: 4px;
                    cursor: pointer;
                    color: var(--ink);
                }
                .documents-sidebar .btn-approve.active {
                    background: #e6f4ea;
                    border-color: #ceead6;
                    color: #137333;
                }
                .documents-sidebar .btn-approve:hover { background: #e6f4ea; }
                
                .documents-sidebar .btn-reject.active {
                    background: #fce8e6;
                    border-color: #fad2cf;
                    color: #c5221f;
                }
                .documents-sidebar .btn-reject:hover { background: #fce8e6; }
            `}</style>
        </aside>
    );
}
