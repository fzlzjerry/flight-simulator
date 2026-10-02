import controls from '../../config/controls.json';

export type Action = keyof typeof controls.keys;
export type ControlsConfig = typeof controls;

/** Controls config (config/controls.json). Edit the JSON to rebind keys (KeyboardEvent.code values). */
export const CONTROLS: ControlsConfig = controls;
