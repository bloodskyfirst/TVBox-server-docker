import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudDriveLoginChallenge, SourceActionInteractionCommand, SourceActionResult } from "../shared/media";
import { executeSourceAction, interactSourceAction } from "./api";
import { readSourceLoginKind, SourceLoginDialog } from "./SourceLoginDialog";

interface CloudDriveLoginPromptProps {
  challenge: CloudDriveLoginChallenge;
  sourceId: string;
  subscriptionId?: string;
  onBack(): void;
  onLoginSuccess(): void | Promise<void>;
}

const LOGIN_STATUS_POLL_MS = 2_000;

export function CloudDriveLoginPrompt(props: CloudDriveLoginPromptProps) {
  const [result, setResult] = useState<SourceActionResult>();
  const [credential, setCredential] = useState("");
  const [error, setError] = useState<string>();
  const [isStarting, setIsStarting] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const requestGenerationRef = useRef(0);
  const requestInFlightRef = useRef(false);
  const completedRef = useRef(false);
  const onLoginSuccessRef = useRef(props.onLoginSuccess);
  const interaction = result?.interaction;
  const kind = interaction ? readSourceLoginKind(interaction) : props.challenge.mode;

  useEffect(() => {
    // App 会随播放器状态变化重新创建 retryPlayer；只更新回调引用，不能因此重新申请二维码。
    onLoginSuccessRef.current = props.onLoginSuccess;
  }, [props.onLoginSuccess]);

  const completeLogin = useCallback(async () => {
    if (completedRef.current) return;
    completedRef.current = true;
    setResult((current) => ({ message: current?.message || `${props.challenge.providerName}登录成功` }));
    await onLoginSuccessRef.current();
  }, [props.challenge.providerName]);

  const startLogin = useCallback(async () => {
    const generation = ++requestGenerationRef.current;
    completedRef.current = false;
    requestInFlightRef.current = true;
    setResult(undefined);
    setCredential("");
    setError(undefined);
    setIsStarting(true);
    try {
      const next = await executeSourceAction(props.sourceId, props.challenge.action, props.subscriptionId);
      if (requestGenerationRef.current !== generation) return;
      setResult(next);
      if (!next.interaction) await completeLogin();
    } catch (startError: unknown) {
      if (requestGenerationRef.current !== generation) return;
      setError(startError instanceof Error ? startError.message : "无法获取网盘登录方式");
    } finally {
      if (requestGenerationRef.current === generation) {
        requestInFlightRef.current = false;
        setIsStarting(false);
      }
    }
  }, [completeLogin, props.challenge.action, props.sourceId, props.subscriptionId]);

  const continueInteraction = useCallback(
    async (command: SourceActionInteractionCommand, silent = false) => {
      if (!interaction || requestInFlightRef.current || completedRef.current) return;
      const generation = requestGenerationRef.current;
      requestInFlightRef.current = true;
      if (!silent) setIsSubmitting(true);
      try {
        const next = await interactSourceAction(props.sourceId, interaction.sessionId, command, props.subscriptionId);
        if (requestGenerationRef.current !== generation) return;
        setError(undefined);
        setResult(next);
        if (!next.interaction) await completeLogin();
      } catch (interactionError: unknown) {
        if (requestGenerationRef.current !== generation) return;
        setError(interactionError instanceof Error ? interactionError.message : "网盘登录状态检查失败");
      } finally {
        if (requestGenerationRef.current === generation) {
          requestInFlightRef.current = false;
          if (!silent) setIsSubmitting(false);
        }
      }
    },
    [completeLogin, interaction, props.sourceId, props.subscriptionId]
  );

  useEffect(() => {
    void startLogin();
    return () => {
      requestGenerationRef.current += 1;
      requestInFlightRef.current = false;
    };
  }, [startLogin]);

  useEffect(() => {
    if (!interaction || kind !== "qr" || error || completedRef.current) return;
    // 只轮询扫码会话状态，不刷新页面也不切换加载态；扫码完成后才重试当前播放。
    const timer = window.setTimeout(() => {
      void continueInteraction({ type: "refresh" }, true);
    }, LOGIN_STATUS_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [continueInteraction, error, interaction, kind, result?.message]);

  const submitCredential = () => {
    const text = credential.trim();
    if (!text) {
      setError("请先填写网盘登录凭证。");
      return;
    }
    void continueInteraction({ text, type: "text" });
  };

  return (
    <SourceLoginDialog
      busy={isSubmitting}
      credentialValue={credential}
      error={error}
      interaction={interaction}
      kind={kind}
      loading={isStarting}
      message={result?.message ?? `请完成${props.challenge.providerName}登录后继续播放`}
      qrImageAlt={`${props.challenge.providerName}登录二维码`}
      success={!isStarting && !error && Boolean(result) && !interaction}
      title={`登录${props.challenge.providerName}`}
      onAndroidBack={() => void continueInteraction({ key: "back", type: "key" })}
      onAndroidConfirm={() => void continueInteraction({ key: "enter", type: "key" })}
      onAndroidTextSubmit={() => void continueInteraction({ text: credential, type: "text" })}
      onClose={props.onBack}
      onCredentialChange={(value) => setCredential(value.slice(0, 16_384))}
      onCredentialSubmit={submitCredential}
      onRefresh={() => {
        if (error) {
          void startLogin();
          return;
        }
        void continueInteraction({ type: "refresh" });
      }}
      onScreenTap={(x, y) => void continueInteraction({ type: "tap", x, y })}
    />
  );
}
