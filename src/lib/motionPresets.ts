import type { Transition, Variants } from 'motion/react';

/** Smooth deceleration curve for panels, modals, drawers, accordions, and message glide */
export const EASE_PANEL: [number, number, number, number] = [0.22, 1, 0.36, 1];

/** Bouncy spring curve for badges, pills, and tactile micro-interactions */
export const EASE_SPRING_BADGE: [number, number, number, number] = [0.34, 1.56, 0.64, 1];

/** Legacy alias aligned with EASE_PANEL so all existing panels share one cohesive curve */
export const EASE_OUT_EXPO: [number, number, number, number] = EASE_PANEL;

export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 30,
  mass: 0.72,
};

export const TAB_SPRING: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 34,
  mass: 0.75,
};

/** Spatial camera zoom-in & graceful workspace pull-back settle spring */
export const SPATIAL_CAMERA_SPRING: Transition = {
  type: 'spring',
  stiffness: 120,
  damping: 22,
  mass: 0.92,
};

export const STAGGER_LIST_VARIANTS: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.04,
      delayChildren: 0.02,
    },
  },
};

export const STAGGER_ITEM_VARIANTS: Variants = {
  hidden: { opacity: 0, x: -6 },
  visible: {
    opacity: 1,
    x: 0,
    transition: { duration: 0.22, ease: EASE_PANEL },
  },
};

export const TACTILE_HOVER = { scale: 1.02 };
export const TACTILE_TAP = { scale: 0.97 };
export const TACTILE_TRANSITION: Transition = {
  duration: 0.22,
  ease: EASE_SPRING_BADGE,
};

export const PANEL_TRANSITION: Transition = {
  duration: 0.26,
  ease: EASE_PANEL,
};

export const MESSAGE_GLIDE_TRANSITION: Transition = {
  duration: 0.28,
  ease: EASE_PANEL,
};

export const ACCORDION_TRANSITION: Transition = {
  duration: 0.26,
  ease: EASE_PANEL,
};

export const MODAL_OVERLAY_VARIANTS: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.2, ease: EASE_PANEL } },
  exit: { opacity: 0, transition: { duration: 0.16, ease: EASE_PANEL } },
};

export const MODAL_PANEL_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: 12 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.26, ease: EASE_PANEL },
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 8,
    transition: { duration: 0.18, ease: EASE_PANEL },
  },
};

export const DRAWER_VARIANTS: Variants = {
  hidden: { x: '100%', opacity: 0.88 },
  visible: {
    x: 0,
    opacity: 1,
    transition: { duration: 0.28, ease: EASE_PANEL },
  },
  exit: {
    x: '100%',
    opacity: 0.88,
    transition: { duration: 0.2, ease: EASE_PANEL },
  },
};

export const FADE_UP_VARIANTS: Variants = {
  hidden: { opacity: 0, y: 10 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.26, ease: EASE_PANEL },
  },
  exit: {
    opacity: 0,
    y: -6,
    transition: { duration: 0.16, ease: EASE_PANEL },
  },
};

export const POPOVER_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.94, y: 6 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.2, ease: EASE_PANEL },
  },
  exit: {
    opacity: 0,
    scale: 0.95,
    y: 4,
    transition: { duration: 0.14, ease: EASE_PANEL },
  },
};

export const CHIP_TAP = TACTILE_TAP;
