import type { CloudDriveLoginChallenge, PlayerStatus } from "../shared/media";
import type { PlaybackErrorCode, PlaybackExecutionResult } from "../shared/playbackPolicy";

export interface PlayerFailure {
  detail?: string;
  errorCode?: PlaybackErrorCode;
  loginChallenge?: CloudDriveLoginChallenge;
  message: string;
  result?: PlaybackExecutionResult;
  title: string;
}

export const STOPPED_PLAYER_STATUS: PlayerStatus = {
  durationSeconds: 0,
  paused: false,
  positionSeconds: 0,
  running: false,
  url: ""
};

export function readErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

export function createPlayerFailure(input: {
  detail?: string;
  errorCode: PlaybackErrorCode;
  loginChallenge?: CloudDriveLoginChallenge;
  message: string;
  title: string;
}): PlayerFailure {
  return {
    detail: input.detail,
    errorCode: input.errorCode,
    loginChallenge: input.loginChallenge,
    message: input.message,
    result: {
      errorCode: input.errorCode,
      message: input.detail ?? input.message,
      status: "failed"
    },
    title: input.title
  };
}
