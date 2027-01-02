export declare const FEEL_SPRING_SMALL: {
  readonly type: "spring";
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
};

export declare const FEEL_SPRING_LARGE: {
  readonly type: "spring";
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
};

export declare const FEEL_EASE_CROSSFADE: readonly [number, number, number, number];

export declare const SKELETON_HANDOFF_DELAY_MS: number;
export declare const SKELETON_CROSSFADE_S: number;
export declare const CARD_STAGGER_S: number;
export declare const CARD_STAGGER_CAP: number;
export declare const HOLD_CONFIRM_MS: number;
export declare const STACK_RECEDE_SCALE: number;
export declare const STACK_RECEDE_RADIUS: number;

export declare const WORKSPACE_SECTION_ORDER: readonly string[];
export declare const SAVED_FILTER_ORDER: readonly string[];

export declare function computeDirectionalSlide(
  orderList: readonly string[],
  prevId: string,
  nextId: string,
): 1 | -1;

export declare function resolveHoldProgress(elapsedMs: number, durationMs?: number): number;

export declare function resolveCardStaggerDelay(
  index: number,
  cap?: number,
  stepS?: number,
): number;

export declare function triggerDetentHaptic(durationMs?: number): boolean;
