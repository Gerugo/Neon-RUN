// ============================================================================
// NEON RUN SURVIVOR — KEYBOARD, POINTER & GAMEPAD INPUT CONTROLLER
// ============================================================================

export interface InputCallbacks {
  isPlaying(): boolean;
  canAcceptRunActions(): boolean;
  isModalOpen(): boolean;
  getPlayerX(): number;
  getRunnerHalfWidth(): number;
  getViewportWidth(): number;
  onTriggerDash(): void;
  onTriggerOverdrive(): void;
  onTogglePause(): void;
  onCloseTopModal(): void;
  onUserGesture(): void;
  onGamepadChange(connected: boolean, padId?: string): void;
}

export interface InputStateSnapshot {
  moveAxis: number;
  pointerActive: boolean;
  pointerTargetX: number;
  gamepadConnected: boolean;
}

export interface InputController {
  getState(): InputStateSnapshot;
  setPointerTargetX(x: number): void;
  clearInputs(): void;
  resetPointer(x: number): void;
  pollGamepad(): void;
  destroy(): void;
}

export function createInputController(canvas: HTMLCanvasElement, callbacks: InputCallbacks): InputController {
  const keys = { left: false, right: false };
  let pointerActive = false;
  let lastPointerClientX = 0;
  let pointerTargetX = 0;

  let gamepadConnected = false;
  let padAxisX = 0;
  let prevDashBtn = false;
  let prevOdBtn = false;
  let prevPauseBtn = false;

  function detectConnectedPad(): Gamepad | null {
    try {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
      const pads = navigator.getGamepads();
      if (!pads) return null;
      for (let i = 0; i < pads.length; i++) {
        const gp = pads[i];
        if (gp && gp.connected) return gp;
      }
    } catch {}
    return null;
  }

  function refreshPadConnectionState() {
    const pad = detectConnectedPad();
    const nextConn = Boolean(pad);
    if (nextConn !== gamepadConnected) {
      gamepadConnected = nextConn;
      callbacks.onGamepadChange(gamepadConnected, pad ? pad.id : undefined);
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    callbacks.onUserGesture();
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
      keys.left = true;
      pointerActive = false;
    } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
      keys.right = true;
      pointerActive = false;
    } else if (!e.repeat && (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'Space')) {
      if (callbacks.isPlaying()) {
        e.preventDefault();
        callbacks.onTriggerDash();
      }
    } else if (!e.repeat && (e.code === 'KeyE' || e.code === 'Enter')) {
      if (callbacks.isPlaying()) {
        e.preventDefault();
        callbacks.onTriggerOverdrive();
      }
    } else if (!e.repeat && (e.code === 'Escape' || e.code === 'KeyP')) {
      if (callbacks.isModalOpen()) {
        e.preventDefault();
        callbacks.onCloseTopModal();
      } else if (callbacks.canAcceptRunActions()) {
        e.preventDefault();
        callbacks.onTogglePause();
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = false;
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = false;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!callbacks.isPlaying()) return;
    callbacks.onUserGesture();
    pointerActive = true;
    lastPointerClientX = e.clientX;
    pointerTargetX = callbacks.getPlayerX();
    if (typeof canvas.setPointerCapture === 'function') {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {}
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointerActive || !callbacks.isPlaying()) return;
    const dx = e.clientX - lastPointerClientX;
    lastPointerClientX = e.clientX;
    const hw = callbacks.getRunnerHalfWidth();
    const vw = Math.max(320, callbacks.getViewportWidth());
    const worldDelta = (dx / vw) * (hw * 2.45);
    pointerTargetX = Math.max(-hw, Math.min(hw, pointerTargetX + worldDelta));
  };

  const onPointerUp = () => {
    pointerActive = false;
  };

  const onBlur = () => {
    keys.left = false;
    keys.right = false;
    pointerActive = false;
    padAxisX = 0;
  };

  const onGamepadConnected = (e: GamepadEvent) => {
    gamepadConnected = true;
    callbacks.onGamepadChange(true, e.gamepad ? e.gamepad.id : undefined);
  };

  const onGamepadDisconnected = () => {
    padAxisX = 0;
    refreshPadConnectionState();
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  window.addEventListener('gamepadconnected', onGamepadConnected);
  window.addEventListener('gamepaddisconnected', onGamepadDisconnected);
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  refreshPadConnectionState();

  function pollGamepad() {
    const gp = detectConnectedPad();
    if (!gp) {
      if (gamepadConnected) {
        gamepadConnected = false;
        callbacks.onGamepadChange(false);
      }
      padAxisX = 0;
      prevDashBtn = false;
      prevOdBtn = false;
      prevPauseBtn = false;
      return;
    }

    if (!gamepadConnected) {
      gamepadConnected = true;
      callbacks.onGamepadChange(true, gp.id);
    }

    const rawX = gp.axes && gp.axes.length > 0 ? gp.axes[0] : 0;
    const dpadL = Boolean(gp.buttons[14]?.pressed);
    const dpadR = Boolean(gp.buttons[15]?.pressed);
    let axis = 0;
    if (dpadL && !dpadR) {
      axis = -1;
    } else if (dpadR && !dpadL) {
      axis = 1;
    } else if (Math.abs(rawX) > 0.16) {
      const norm = (Math.abs(rawX) - 0.16) / 0.84;
      axis = Math.sign(rawX) * Math.pow(Math.min(1, norm), 1.35);
    }
    padAxisX = axis;
    if (Math.abs(axis) > 0.01) {
      pointerActive = false;
    }

    const dashDown = Boolean(gp.buttons[0]?.pressed || gp.buttons[1]?.pressed || gp.buttons[4]?.pressed);
    const odDown = Boolean(
      gp.buttons[2]?.pressed ||
        gp.buttons[3]?.pressed ||
        gp.buttons[5]?.pressed ||
        gp.buttons[7]?.pressed
    );
    const pauseDown = Boolean(gp.buttons[9]?.pressed);

    if (dashDown && !prevDashBtn && callbacks.isPlaying()) {
      callbacks.onUserGesture();
      callbacks.onTriggerDash();
    }
    if (odDown && !prevOdBtn && callbacks.isPlaying()) {
      callbacks.onUserGesture();
      callbacks.onTriggerOverdrive();
    }
    if (pauseDown && !prevPauseBtn && callbacks.canAcceptRunActions()) {
      callbacks.onUserGesture();
      callbacks.onTogglePause();
    }

    prevDashBtn = dashDown;
    prevOdBtn = odDown;
    prevPauseBtn = pauseDown;
  }

  function clearInputs() {
    keys.left = false;
    keys.right = false;
    pointerActive = false;
    padAxisX = 0;
  }

  function resetPointer(x: number) {
    pointerActive = false;
    pointerTargetX = x;
  }

  function getState(): InputStateSnapshot {
    const keyAxis = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    const moveAxis = keyAxis !== 0 ? keyAxis : padAxisX;
    return {
      moveAxis,
      pointerActive,
      pointerTargetX,
      gamepadConnected,
    };
  }

  function destroy() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('gamepadconnected', onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', onGamepadDisconnected);
    canvas.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
  }

  return {
    getState,
    setPointerTargetX(x: number) {
      pointerTargetX = x;
    },
    clearInputs,
    resetPointer,
    pollGamepad,
    destroy,
  };
}
