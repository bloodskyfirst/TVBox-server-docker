import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { SourceActionInteraction } from "../shared/media";

export type SourceLoginKind = "credential" | "qr" | "screen";

interface SourceLoginDialogProps {
  busy?: boolean;
  credentialValue?: string;
  error?: string;
  interaction?: SourceActionInteraction;
  kind: SourceLoginKind;
  loading?: boolean;
  message: string;
  qrImageAlt?: string;
  success?: boolean;
  title: string;
  onAndroidBack?(): void;
  onAndroidConfirm?(): void;
  onAndroidTextSubmit?(): void;
  onClose(): void;
  onCredentialChange?(value: string): void;
  onCredentialSubmit?(): void;
  onRefresh?(): void;
  onScreenTap?(x: number, y: number): void;
}

export function readSourceLoginKind(interaction: SourceActionInteraction): SourceLoginKind {
  // 兼容尚未携带 kind 的旧后端：历史 cloud_ 会话只用于 BaoTvBox 自生成二维码。
  return interaction.kind ?? (interaction.sessionId.startsWith("cloud_") ? "qr" : "screen");
}

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

export function SourceLoginDialog(props: SourceLoginDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [showCredential, setShowCredential] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const state = props.success ? "success" : props.error ? "error" : props.loading || props.busy ? "busy" : "waiting";
  const stateLabel =
    state === "success"
      ? "已登录"
      : state === "error"
        ? "失败"
        : state === "busy"
          ? "验证中"
          : props.kind === "qr"
            ? "等待扫码"
            : props.kind === "credential"
              ? "等待凭证"
              : "等待操作";
  const instruction = useMemo(() => {
    if (props.success) return "登录状态已保存，可以继续使用当前网盘。";
    if (props.kind === "qr") return "请使用对应网盘 App 扫码确认；页面只更新登录状态，不会刷新或移动。";
    if (props.kind === "credential") return "凭证只写入 BaoTvBox 独立数据文件，不进入订阅地址或页面日志。";
    return "可直接扫码，也可以点击画面并使用下方按键完成第三方登录。";
  }, [props.kind, props.success]);

  const focusControls = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("[data-login-dialog-control]:not(:disabled)") ?? []);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      const controls = focusControls();
      setFocusIndex(0);
      controls[0]?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      const previous = previousFocusRef.current;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [props.kind]);

  useEffect(() => {
    setShowCredential(false);
  }, [props.interaction?.sessionId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "ArrowLeft" &&
        event.key !== "ArrowRight" &&
        event.key !== "Enter" &&
        event.key !== "Escape" &&
        event.key !== "Backspace" &&
        event.key !== "Tab"
      ) {
        return;
      }

      const editable = isEditableTarget(event.target);
      if (event.key === "Escape" || (event.key === "Backspace" && !editable)) {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
        return;
      }
      if (event.key === "Backspace" && editable) return;

      const controls = focusControls();
      if (controls.length === 0) return;
      if (event.key === "Enter") {
        if (event.target instanceof HTMLButtonElement) {
          event.preventDefault();
          event.stopPropagation();
          event.target.click();
        } else if (event.target instanceof HTMLInputElement && props.kind === "credential") {
          event.preventDefault();
          event.stopPropagation();
          props.onCredentialSubmit?.();
        }
        return;
      }
      if (editable && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return;

      event.preventDefault();
      event.stopPropagation();
      const currentIndex = Math.max(
        0,
        controls.findIndex((control) => control === document.activeElement)
      );
      const step = event.key === "ArrowUp" || event.key === "ArrowLeft" || (event.key === "Tab" && event.shiftKey) ? -1 : 1;
      const nextIndex = (currentIndex + step + controls.length) % controls.length;
      controls[nextIndex]?.focus({ preventScroll: true });
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [props]);

  const controlProps = (index: number) => ({
    "data-focused": focusIndex === index,
    "data-login-dialog-control": true,
    onFocus: () => setFocusIndex(index)
  });
  let controlIndex = 0;
  const nextControlProps = () => controlProps(controlIndex++);

  const handleScreenClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!props.interaction || !props.onScreenTap || props.busy) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const x = Math.max(
      0,
      Math.min(props.interaction.viewportWidth - 1, Math.round(((event.clientX - bounds.left) / bounds.width) * props.interaction.viewportWidth))
    );
    const y = Math.max(
      0,
      Math.min(props.interaction.viewportHeight - 1, Math.round(((event.clientY - bounds.top) / bounds.height) * props.interaction.viewportHeight))
    );
    props.onScreenTap(x, y);
  };

  return createPortal(
    <div
      className="source-login-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section aria-label={props.title} aria-modal="true" className="source-login-dialog" data-kind={props.kind} ref={dialogRef} role="dialog">
        <header className="source-login-heading">
          <div>
            <span>网盘登录</span>
            <h2>{props.title}</h2>
          </div>
          <strong data-state={state}>
            <i aria-hidden="true" />
            {stateLabel}
          </strong>
        </header>

        <div className="source-login-content">
          <div className="source-login-stage">
            {props.loading ? (
              <div className="source-login-loading" role="status">
                <i aria-hidden="true" />
                <span>正在获取登录方式…</span>
              </div>
            ) : null}
            {props.success ? (
              <div className="source-login-success" role="status">
                <span aria-hidden="true">✓</span>
                <strong>登录完成</strong>
              </div>
            ) : null}
            {!props.loading && !props.success && props.interaction?.imageDataUrl ? (
              props.kind === "screen" ? (
                <button
                  aria-label="点击 Android 登录画面"
                  className="source-login-screen"
                  disabled={props.busy}
                  tabIndex={-1}
                  type="button"
                  onClick={handleScreenClick}
                >
                  <img alt="Android 登录界面" draggable={false} src={props.interaction.imageDataUrl} />
                </button>
              ) : (
                <div className="source-login-qr-frame">
                  <img alt={props.qrImageAlt ?? "网盘登录二维码"} draggable={false} src={props.interaction.imageDataUrl} />
                </div>
              )
            ) : null}
            {!props.loading && !props.success && props.kind === "credential" && props.interaction ? (
              <label className="source-login-credential">
                <span>{props.interaction.inputLabel || "网盘登录凭证"}</span>
                <div>
                  <input
                    {...nextControlProps()}
                    aria-label={props.interaction.inputLabel || "网盘登录凭证"}
                    autoComplete="off"
                    disabled={props.busy}
                    placeholder={props.interaction.inputPlaceholder}
                    type={props.interaction.inputSecret !== false && !showCredential ? "password" : "text"}
                    value={props.credentialValue ?? ""}
                    onChange={(event) => props.onCredentialChange?.(event.target.value)}
                  />
                  {props.interaction.inputSecret !== false ? (
                    <button
                      {...nextControlProps()}
                      aria-label={showCredential ? "隐藏凭证" : "显示凭证"}
                      className="source-login-reveal"
                      type="button"
                      onClick={() => setShowCredential((current) => !current)}
                    >
                      {showCredential ? "隐藏" : "显示"}
                    </button>
                  ) : null}
                </div>
              </label>
            ) : null}
          </div>

          <aside className="source-login-details">
            <div className="source-login-status-copy" aria-live="polite">
              <span>当前状态</span>
              <strong>{props.error || props.message}</strong>
            </div>
            <p>{instruction}</p>
            <div className="source-login-actions">
              {props.kind === "credential" && props.interaction && !props.success ? (
                <button
                  {...nextControlProps()}
                  className="primary-button"
                  disabled={props.busy || !(props.credentialValue ?? "").trim()}
                  type="button"
                  onClick={props.onCredentialSubmit}
                >
                  {props.busy ? "正在保存…" : "保存凭证"}
                </button>
              ) : null}
              {props.kind !== "credential" && !props.success && props.onRefresh ? (
                <button {...nextControlProps()} className="primary-button" disabled={props.busy} type="button" onClick={props.onRefresh}>
                  {props.busy ? "正在刷新…" : props.error ? "重新获取登录方式" : props.kind === "qr" ? "刷新登录状态" : "刷新登录画面"}
                </button>
              ) : null}
              {props.kind === "screen" && !props.success ? (
                <>
                  <button {...nextControlProps()} className="ghost-button" disabled={props.busy} type="button" onClick={props.onAndroidBack}>
                    返回
                  </button>
                  <button {...nextControlProps()} className="ghost-button" disabled={props.busy} type="button" onClick={props.onAndroidConfirm}>
                    确认
                  </button>
                  <input
                    {...nextControlProps()}
                    aria-label="Android 登录输入内容"
                    disabled={props.busy}
                    placeholder="需要时输入文字"
                    value={props.credentialValue ?? ""}
                    onChange={(event) => props.onCredentialChange?.(event.target.value)}
                  />
                  <button
                    {...nextControlProps()}
                    className="ghost-button"
                    disabled={props.busy || !(props.credentialValue ?? "")}
                    type="button"
                    onClick={props.onAndroidTextSubmit}
                  >
                    发送文字
                  </button>
                </>
              ) : null}
              <button {...nextControlProps()} aria-label="关闭登录窗口" className="ghost-button source-login-close" type="button" onClick={props.onClose}>
                {props.success ? "完成" : "取消"}
              </button>
            </div>
          </aside>
        </div>
      </section>
    </div>,
    document.body
  );
}
