/**
 * 简体中文 — Phase 14: image quality (sharpening, the automatic resolution).
 */
import type { Dictionary } from './types';

export const ZH_PHASE14: Dictionary = {
  exact: {
    'Sharpening': '锐化',
    'Normal': '标准',
    'Strong': '强',
    'Auto lowers the resolution only when the graphics card is what holds the frame rate back, and never below one pixel per CSS pixel; below the full ratio the picture is upscaled with contrast-adaptive sharpening.':
      '自动模式只在显卡拖慢帧率时才降低分辨率，且不低于每个 CSS 像素一个像素；低于满分辨率时，画面会经对比度自适应锐化放大。',
  },
  patterns: [],
};
