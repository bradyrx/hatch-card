// Presets: a light level, color, sound and volume. The YAML can hold starting
// values; saving from the card writes compact JSON to an input_text helper,
// which every phone shares and which wins over the YAML.

// An input_text state can't be longer than this.
export const PRESET_MAX_LENGTH = 255;
export const PRESET_NAME_MAX_LENGTH = 24;

const percent = (value) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : undefined;
};

const rgb = (value) => (Array.isArray(value) && value.length === 3 && value.every((n) => Number.isFinite(n)) ? value : undefined);

function readSaved(state) {
    if (typeof state !== 'string' || !state.startsWith('{')) return null;
    try {
        const saved = JSON.parse(state);
        return { name: saved.n || undefined, brightness: percent(saved.b), color: rgb(saved.c), sound: typeof saved.s === 'string' ? saved.s : undefined, volume: percent(saved.v) };
    } catch (_) {
        return null;
    }
}

// Minutes since midnight. YAML 1.1 reads an unquoted 17:00 as the number 1020.
export function parseFrom(value) {
    if (typeof value === 'number') return value >= 0 && value < 1440 ? value : null;
    const match = /^(\d{1,2}):(\d{2})/.exec(value || '');
    if (!match) return null;
    const minutes = Number(match[1]) * 60 + Number(match[2]);
    return minutes < 1440 ? minutes : null;
}

// Settings left undefined are left alone. Brightness 0 turns the light off and
// an empty sound stops the sound.
export function resolvePresets(config, hass) {
    return (Array.isArray(config?.presets) ? config.presets : []).map((preset, index) => {
        const saved = preset.entity ? readSaved(hass?.states?.[preset.entity]?.state) : null;
        const values = saved || {
            brightness: percent(preset.brightness),
            color: rgb(preset.color),
            sound: typeof preset.sound_mode === 'string' ? preset.sound_mode : undefined,
            volume: percent(preset.volume),
        };
        return {
            ...values,
            index,
            name: saved?.name || preset.name || `Preset ${index + 1}`,
            icon: preset.icon,
            entity: preset.entity,
            from: parseFrom(preset.from),
            filled: [values.brightness, values.color, values.sound, values.volume].some((v) => v !== undefined),
        };
    });
}

export function encodePreset({ name, brightness, color, sound, volume }) {
    return JSON.stringify({ n: name, b: brightness, c: color, s: sound, v: volume });
}

// The preset whose start time was reached last; before the first one, the
// latest from the evening before.
export function defaultPreset(presets, minutes) {
    const timed = presets.filter((p) => p.filled && p.from !== null).sort((a, b) => a.from - b.from);
    return timed.filter((p) => p.from <= minutes).at(-1) || timed.at(-1) || null;
}

export function minutesNow(timeZone, now = new Date()) {
    const options = { hour: 'numeric', minute: 'numeric', hourCycle: 'h23' };
    let parts;
    try {
        parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone }).formatToParts(now);
    } catch (_) {
        parts = new Intl.DateTimeFormat('en-US', options).formatToParts(now);
    }
    const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
    return get('hour') * 60 + get('minute');
}
