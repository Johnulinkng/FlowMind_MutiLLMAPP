import React from 'react';

interface ConfirmDialogProps {
    isOpen: boolean;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm: () => void;
    onCancel: () => void;
}

export function ConfirmDialog({
    isOpen,
    title,
    message,
    confirmText = "确定",
    cancelText = "取消",
    onConfirm,
    onCancel
}: ConfirmDialogProps) {
    if (!isOpen) return null;

    return (
        <div className="confirm-dialog-overlay">
            <div className="dialog-content">
                <div className="dialog-header">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--danger, #ef4444)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                        <line x1="12" y1="9" x2="12" y2="13"/>
                        <line x1="12" y1="17" x2="12.01" y2="17"/>
                    </svg>
                    <h3>{title}</h3>
                </div>
                <div className="dialog-body">
                    <p>{message}</p>
                </div>
                <div className="dialog-footer">
                    <button className="btn-cancel" onClick={onCancel}>{cancelText}</button>
                    <button className="btn-confirm-danger" onClick={onConfirm}>{confirmText}</button>
                </div>
            </div>
            
            <style>{`
                .confirm-dialog-overlay {
                    position: fixed;
                    top: 0; left: 0; right: 0; bottom: 0;
                    background: rgba(0, 0, 0, 0.5);
                    backdrop-filter: blur(2px);
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    z-index: 10000;
                    opacity: 0;
                    animation: fadeIn 250ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
                }
                .confirm-dialog-overlay .dialog-content {
                    background: var(--bg-elevated);
                    border: 1px solid var(--border);
                    border-radius: var(--r-md);
                    width: 400px;
                    max-width: 90%;
                    box-shadow: 0 10px 25px rgba(0,0,0,0.2);
                    padding: 24px;
                    opacity: 0;
                    transform: scale(0.96);
                    animation: zoomIn 250ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
                }
                .confirm-dialog-overlay .dialog-header {
                    display: flex;
                    align-items: center;
                    gap: 12px;
                    margin-bottom: 12px;
                }
                .confirm-dialog-overlay .dialog-header h3 {
                    margin: 0;
                    font-size: 1.1rem;
                    color: var(--ink);
                }
                .confirm-dialog-overlay .dialog-body p {
                    margin: 0 0 24px 0;
                    font-size: 0.9rem;
                    color: var(--ink-muted);
                    line-height: 1.5;
                }
                .confirm-dialog-overlay .dialog-footer {
                    display: flex;
                    justify-content: flex-end;
                    gap: 12px;
                }
                .confirm-dialog-overlay .btn-cancel {
                    padding: 8px 16px;
                    background: transparent;
                    border: 1px solid var(--border);
                    border-radius: var(--r-sm);
                    color: var(--ink);
                    cursor: pointer;
                    font-weight: 500;
                    transition: all 0.2s;
                }
                .confirm-dialog-overlay .btn-cancel:hover {
                    background: var(--bg-hover);
                }
                .confirm-dialog-overlay .btn-confirm-danger {
                    padding: 8px 16px;
                    background: var(--danger, #ef4444);
                    border: none;
                    border-radius: var(--r-sm);
                    color: white;
                    cursor: pointer;
                    font-weight: 500;
                    transition: all 0.2s;
                }
                .confirm-dialog-overlay .btn-confirm-danger:hover {
                    filter: brightness(1.1);
                }
                @keyframes fadeIn {
                    from { opacity: 0; }
                    to { opacity: 1; }
                }
                @keyframes zoomIn {
                    from { opacity: 0; transform: scale(0.96); }
                    to { opacity: 1; transform: scale(1); }
                }
            `}</style>
        </div>
    );
}
