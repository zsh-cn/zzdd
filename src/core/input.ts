import { EventBus } from './events';

export class InputManager {
  private keysDown = new Set<string>();
  private keysPressed = new Set<string>();
  private keysReleased = new Set<string>();
  private mouseDown = new Set<number>();
  private mousePressed = new Set<number>();
  private mouseReleased = new Set<number>();
  deltaX = 0;
  deltaY = 0;
  wheel = 0;
  locked = false;
  debugLock = false; // testing / fallback override
  enabled = true;
  private canvas: HTMLElement;
  private bus: EventBus;
  onKeyDownCallback?: (code: string, ev: KeyboardEvent) => void;

  constructor(canvas: HTMLElement, bus: EventBus) {
    this.canvas = canvas;
    this.bus = bus;

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        // Let users type and Tab-navigate freely in form fields; only Escape is handled globally
        if (e.code !== 'Escape') return;
        e.preventDefault();
      }
      if (e.code === 'Tab' || e.code === 'Space') e.preventDefault();
      if (!e.repeat) {
        this.keysPressed.add(e.code);
        this.onKeyDownCallback?.(e.code, e);
      }
      this.keysDown.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keysDown.delete(e.code);
      this.keysReleased.add(e.code);
    });

    window.addEventListener('blur', () => {
      this.keysDown.clear();
      this.mouseDown.clear();
      this.keysPressed.clear();
      this.mousePressed.clear();
      this.deltaX = 0;
      this.deltaY = 0;
      this.wheel = 0;
      this.dragLookActive = false;
      this.bus.emit('windowBlur');
    });

    document.addEventListener('mousemove', (e) => {
      if (this.locked || this.debugLock) {
        this.deltaX += e.movementX || 0;
        this.deltaY += e.movementY || 0;
      } else if (this.dragLookActive) {
        this.deltaX += e.movementX || 0;
        this.deltaY += e.movementY || 0;
      }
    });

    canvas.addEventListener('mousedown', (e) => {
      this.mouseDown.add(e.button);
      this.mousePressed.add(e.button);
      if (!this.locked && !this.debugLock && e.button === 0) {
        this.dragLookActive = true;
        this.bus.emit('canvasClicked');
      }
    });

    window.addEventListener('mouseup', (e) => {
      this.mouseDown.delete(e.button);
      this.mouseReleased.add(e.button);
      if (e.button === 0) this.dragLookActive = false;
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('wheel', (e) => {
      this.wheel += Math.sign(e.deltaY);
    }, { passive: true });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.bus.emit('pointerlockchange', this.isPointerActive());
    });

    document.addEventListener('pointerlockerror', () => {
      this.bus.emit('pointerlockerror');
    });
  }

  dragLookActive = false;

  isPointerActive(): boolean {
    return this.locked || this.debugLock;
  }

  requestLock(): void {
    try {
      const res = (this.canvas as any).requestPointerLock?.({ unadjustedMovement: false });
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {
      /* ignore */
    }
  }

  exitLock(): void {
    try {
      if (document.pointerLockElement) document.exitPointerLock();
    } catch {
      /* ignore */
    }
  }

  isDown(code: string): boolean {
    return this.enabled && this.keysDown.has(code);
  }

  wasPressed(code: string): boolean {
    return this.enabled && this.keysPressed.has(code);
  }

  wasReleased(code: string): boolean {
    return this.enabled && this.keysReleased.has(code);
  }

  isMouseDown(btn: number): boolean {
    return this.enabled && (this.mouseDown.has(btn) || (btn === 0 && !this.locked && this.debugLockFire));
  }

  debugLockFire = false;

  wasMousePressed(btn: number): boolean {
    return this.enabled && this.mousePressed.has(btn);
  }

  wasMouseReleased(btn: number): boolean {
    return this.enabled && this.mouseReleased.has(btn);
  }

  endFrame(): void {
    this.keysPressed.clear();
    this.keysReleased.clear();
    this.mousePressed.clear();
    this.mouseReleased.clear();
    this.deltaX = 0;
    this.deltaY = 0;
    this.wheel = 0;
  }

  clearAll(): void {
    this.keysDown.clear();
    this.keysPressed.clear();
    this.keysReleased.clear();
    this.mouseDown.clear();
    this.mousePressed.clear();
    this.mouseReleased.clear();
    this.deltaX = 0;
    this.deltaY = 0;
    this.wheel = 0;
    this.dragLookActive = false;
  }
}
