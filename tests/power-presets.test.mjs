// Power button, large sliders and presets, against the built card in jsdom.
// The fake Hatch answers a service call first and reports its new state later,
// as the real one does.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, after, afterEach } from "node:test";
import { defaultPreset, minutesNow, parseFrom, resolvePresets } from "../src/presets.js";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
for (const key of ["window", "document", "customElements", "HTMLElement", "Element", "Node", "CustomEvent", "Event", "Document", "CSSStyleSheet", "ShadowRoot", "navigator", "history"]) {
  try { globalThis[key] = dom.window[key]; } catch (_) {}
}
console.info = () => {};
// Without it the card waits for Home Assistant to load, and node never exits.
customElements.define("ha-form", class extends dom.window.HTMLElement {});
await import("../hatch-card.js");
after(() => dom.window.close());
// A card left behind by a failed test keeps its timer, and node, running.
afterEach(() => document.querySelectorAll("hatch-card").forEach((card) => card.remove()));

const MP = "media_player.hatch";
const LIGHT = "light.hatch";
const NAP = "input_text.hatch_nap";
const BED = "input_text.hatch_bedtime";
const REPORT_DELAY = 20;

function makeHatch(config = {}, { light = "off", media = "idle", states = {}, fail = [] } = {}) {
  const card = document.createElement("hatch-card");
  card.setConfig({ media_player_entity: MP, light_entity: LIGHT, show_volume_buttons: false, ...config });
  const calls = [];
  const hass = {
    connection: { subscribeMessage: () => Promise.resolve(() => {}), addEventListener() {}, removeEventListener() {} },
    config: { time_zone: "UTC" },
    services: {},
    states: {
      [MP]: { state: media, attributes: { sound_mode: "BrownNoise", sound_mode_list: ["BrownNoise", "Ocean"], volume_level: 0.25, supported_features: 69636 } },
      [LIGHT]: { state: light, attributes: { brightness: 128, rgb_color: [255, 100, 0] } },
      ...states,
    },
  };
  const report = (id, state, attributes = {}) => setTimeout(() => {
    const old = card.hass.states[id];
    card.hass = { ...card.hass, states: { ...card.hass.states, [id]: { state: state ?? old.state, attributes: { ...old.attributes, ...attributes } } } };
  }, REPORT_DELAY);
  hass.callService = async (domain, service, data) => {
    const states = card.hass.states;
    calls.push({ call: `${domain}.${service}`, data, light: states[LIGHT].state, media: states[MP].state, volume: states[MP].attributes.volume_level });
    if (fail.includes(`${domain}.${service}`)) throw new Error("no connection");
    if (service === "turn_on") report(LIGHT, "on");
    if (service === "turn_off") report(LIGHT, "off");
    if (service === "volume_set") report(MP, null, { volume_level: data.volume_level });
    if (service === "media_stop") report(MP, "idle");
    if (service === "media_play") report(MP, "playing");
    if (service === "select_sound_mode") report(MP, "playing", { sound_mode: data.sound_mode });
    if (service === "set_value") report(data.entity_id, data.value);
  };
  card.hass = hass;
  document.body.appendChild(card);
  return { card, calls };
}

const names = (calls) => calls.map((c) => c.call);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(card) {
  await card.updateComplete;
  for (let i = 0; i < 100; i++) {
    await pause(20);
    if (card._powerTarget === null && i > 8) break;
  }
  await card.updateComplete;
}
const $ = (card, sel) => card.shadowRoot.querySelector(sel);

function pointer(el, type, x, y, pointerType = "touch") {
  const e = new dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
  el.dispatchEvent(e);
}
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
const box = (el, width, height) => { el.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: height, width, height }); };

test("power turns the light and the sound on when no preset is due", async () => {
  const { card, calls } = makeHatch({ show_power_button: true });
  await card.updateComplete;
  $(card, ".power-button").click();
  await idle(card);
  assert.deepEqual(names(calls), ["light.turn_on", "media_player.media_play"]);
  assert.equal(calls[1].light, "on", "the sound waits until the light is reported on");
  assert.equal($(card, ".power-button").getAttribute("aria-pressed"), "true");
  card.remove();
});

test("power off stops both, one after the other, and keeps the volume", async () => {
  const { card, calls } = makeHatch({ show_power_button: true }, { light: "on", media: "playing" });
  await card.updateComplete;
  $(card, ".power-button").click();
  await idle(card);
  assert.deepEqual(names(calls), ["light.turn_off", "media_player.media_stop"]);
  assert.equal(calls[1].light, "off");
  card.remove();
});

test("a second tap on power reverses the first", async () => {
  const { card, calls } = makeHatch({ show_power_button: true });
  await card.updateComplete;
  $(card, ".power-button").click();
  await pause(REPORT_DELAY + 15);
  $(card, ".power-button").click();
  await idle(card);
  assert.ok(!names(calls).includes("media_player.media_play"), "the first run stops");
  assert.equal(card.hass.states[LIGHT].state, "off");
  card.remove();
});

test("the icon can use the power action", async () => {
  const { card, calls } = makeHatch({ tap_action: { action: "power" } });
  card._handleAction(card._config.tap_action);
  await idle(card);
  assert.equal(names(calls)[0], "light.turn_on");
  card.remove();
});

test("power starts the preset for the time of day", async () => {
  const presets = [
    { name: "Any time", from: "00:00", brightness: 30, color: [255, 0, 0], sound_mode: "Ocean", volume: 15 },
    { name: "No time", brightness: 90, sound_mode: "BrownNoise" },
  ];
  const { card, calls } = makeHatch({ show_power_button: true, presets });
  await card.updateComplete;
  $(card, ".power-button").click();
  await idle(card);
  assert.deepEqual(names(calls), ["media_player.volume_set", "light.turn_on", "media_player.select_sound_mode"]);
  assert.equal(calls[0].data.volume_level, 0.15);
  assert.deepEqual(calls[1].data, { entity_id: LIGHT, brightness_pct: 30, rgb_color: [255, 0, 0] });
  assert.equal(calls[2].data.sound_mode, "Ocean");
  assert.equal(calls[2].light, "on");
  card.remove();
});

test("a preset's sound waits for its volume, which a Rest Baby sends again with the sound", async () => {
  const { card, calls } = makeHatch({ show_presets: true, presets: [{ name: "Nap", brightness: 50, sound_mode: "Ocean", volume: 10 }] }, { light: "on" });
  await card.updateComplete;
  $(card, ".presets-row button").click();
  await idle(card);
  assert.equal(calls.at(-1).call, "media_player.select_sound_mode");
  assert.equal(calls.at(-1).volume, 0.1);
  card.remove();
});

test("a failed light still starts the sound", async () => {
  const { card, calls } = makeHatch({ show_presets: true, presets: [{ name: "Nap", brightness: 30, sound_mode: "Ocean" }] }, { fail: ["light.turn_on"] });
  await card.updateComplete;
  $(card, ".presets-row button").click();
  await idle(card);
  assert.equal(names(calls).at(-1), "media_player.select_sound_mode");
  card.remove();
});

test("preset times: day, evening, before the first, and YAML's number form", () => {
  const presets = resolvePresets({ presets: [
    { name: "Nap", from: "07:00", volume: 20 }, { name: "Bedtime", from: 1020, volume: 30 }, { name: "Empty", from: "12:00" },
  ] }, null);
  const at = (h, m = 0) => defaultPreset(presets, h * 60 + m).name;
  assert.deepEqual([at(7), at(13), at(16, 59), at(17), at(23), at(3)], ["Nap", "Nap", "Nap", "Bedtime", "Bedtime", "Bedtime"]);
  assert.equal(defaultPreset([], 600), null);
  assert.deepEqual([parseFrom("17:30"), parseFrom("25:00"), parseFrom(undefined)], [1050, null, null]);
  assert.equal(minutesNow("America/Denver", new Date("2026-12-24T07:30:00Z")), 30);
});

test("presets save to their helper, and the saved one wins over the YAML", async () => {
  const { card, calls } = makeHatch({ show_presets: true, presets: [
    { name: "Nap", entity: NAP, brightness: 10, sound_mode: "Ocean" }, { name: "Spare", entity: BED },
  ] }, { light: "on", media: "playing", states: { [NAP]: { state: "unknown", attributes: {} }, [BED]: { state: "", attributes: {} } } });
  await card.updateComplete;
  const labels = () => [...card.shadowRoot.querySelectorAll(".presets-row .action-button span")].map((n) => n.textContent);
  assert.deepEqual(labels(), ["Nap"], "an empty slot has no button");

  $(card, '[aria-label="Save a preset"]').click();
  await card.updateComplete;
  const [nap, spare] = card.shadowRoot.querySelectorAll(".hc-preset");
  spare.querySelector("input").value = "Story time";
  spare.querySelector("input").dispatchEvent(new Event("input"));
  await card.updateComplete;
  spare.querySelector("button").click();
  nap.querySelector("button").click();
  await pause(REPORT_DELAY * 3);
  await card.updateComplete;
  assert.deepEqual(JSON.parse(calls[0].data.value), { n: "Story time", b: 50, c: [255, 100, 0], s: "BrownNoise", v: 25 });
  assert.deepEqual(labels(), ["Nap", "Story time"]);
  assert.equal(card._presets()[0].sound, "BrownNoise");
  card.remove();
});

test("a preset saved with the light off turns the light off and keeps the sound", async () => {
  const saved = JSON.stringify({ n: "Dark", b: 0, s: "Ocean", v: 20 });
  const { card, calls } = makeHatch({ show_presets: true, presets: [{ entity: NAP }] }, { light: "on", media: "playing", states: { [NAP]: { state: saved, attributes: {} } } });
  await card.updateComplete;
  $(card, ".presets-row button").click();
  await idle(card);
  assert.deepEqual(names(calls), ["light.turn_off", "media_player.volume_set", "media_player.select_sound_mode"]);
  card.remove();
});

test("nothing can be saved while the Hatch is off", async () => {
  const { card } = makeHatch({ show_presets: true, presets: [{ name: "Nap", entity: NAP }] });
  card._dialog = { type: "presets", names: {} };
  await card.updateComplete;
  assert.equal($(card, ".hc-preset button").disabled, true);
  card.remove();
});

test("expand_sliders: a drag sets the value, a tap opens a large slider", async () => {
  for (const type of ["touch", "mouse"]) {
    const { card, calls } = makeHatch({ show_volume_slider: true, expand_sliders: true });
    await card.updateComplete;
    const bar = $(card, ".slider-container");
    box(bar, 200, 40);

    // Volume starts at 25%. The finger lands at 60% and moves 35% to the right.
    pointer(bar, "pointerdown", 120, 20, type);
    pointer(bar, "pointermove", 126, 20, type);
    await card.updateComplete;
    assert.equal(bar.querySelector(".slider-fill").style.width, "28%", "the level follows the finger without a jump");
    pointer(bar, "pointermove", 190, 20, type);
    pointer(bar, "pointerup", 190, 20, type);
    click(bar);
    await card.updateComplete;
    assert.deepEqual(calls.map((c) => c.data.volume_level), [0.6], type);
    assert.equal($(card, ".hc-dialog"), null, "a drag doesn't open the large slider");

    pointer(bar, "pointerdown", 20, 20, type);
    pointer(bar, "pointerup", 20, 20, type);
    click(bar);
    await card.updateComplete;
    assert.equal(calls.length, 1, "a tap doesn't change the value");
    const large = $(card, ".hc-dialog .slider-container.large");
    assert.ok(large, "a tap opens the large slider");

    box(large, 100, 300);
    pointer(large, "pointerdown", 50, 200, type);
    pointer(large, "pointermove", 50, 75, type);
    pointer(large, "pointerup", 50, 75, type);
    assert.equal(calls.at(-1).data.volume_level, 0.75, "up is louder");
    card.remove();
  }
});

test("without expand_sliders a tap still sets the value", async () => {
  const { card, calls } = makeHatch({ show_volume_slider: true });
  await card.updateComplete;
  const bar = $(card, ".slider-container");
  box(bar, 200, 40);
  pointer(bar, "pointerdown", 100, 20);
  pointer(bar, "pointerup", 100, 20);
  click(bar);
  await card.updateComplete;
  assert.equal(calls[0].data.volume_level, 0.5);
  assert.equal($(card, ".hc-dialog"), null);
  card.remove();
});

test("a touch on a slider doesn't start a swipe on a pop-up around the card", async () => {
  const { card } = makeHatch({ show_volume_slider: true });
  await card.updateComplete;
  let reached = 0;
  document.body.addEventListener("touchstart", () => reached++);
  const touch = (sel) => $(card, sel).dispatchEvent(new Event("touchstart", { bubbles: true, composed: true }));
  touch(".slider-container");
  assert.equal(reached, 0);
  touch(".info");
  assert.equal(reached, 1, "the rest of the card still can");
  card.remove();
});

test("touches in the large slider don't reach a pop-up around the card", async () => {
  const { card } = makeHatch({ show_volume_slider: true, expand_sliders: true });
  await card.updateComplete;
  let reached = 0;
  document.body.addEventListener("touchmove", () => reached++);
  card._dialog = { type: "slider", key: "volume" };
  await card.updateComplete;
  $(card, ".slider-container.large").dispatchEvent(new Event("touchmove", { bubbles: true, composed: true }));
  assert.equal(reached, 0);
  card.remove();
});

test("a late close event from one dialog leaves the next one open", async () => {
  const { card } = makeHatch({ show_volume_slider: true, show_presets: true, presets: [{ name: "Nap", entity: NAP }] });
  await card.updateComplete;
  card._dialog = { type: "slider", key: "volume" };
  await card.updateComplete;
  const first = $(card, ".hc-dialog");
  card._closeDialog();
  await card.updateComplete;
  card._dialog = { type: "presets", names: {} };
  await card.updateComplete;
  first.dispatchEvent(new Event("close"));
  await card.updateComplete;
  assert.ok($(card, ".hc-preset"));
  $(card, ".hc-dialog").removeAttribute("open");
  $(card, ".hc-dialog").dispatchEvent(new Event("close"));
  await card.updateComplete;
  assert.equal($(card, ".hc-dialog"), null, "closing with Escape still works");
  card.remove();
});

test("each line of presets takes one grid row", () => {
  const preset = { name: "P", volume: 10 };
  const rows = (presets) => {
    const { card } = makeHatch({ show_presets: true, presets });
    card.remove();
    return card.getGridOptions().rows;
  };
  const some = (count) => rows(Array(count).fill(preset));
  assert.equal(some(4) - some(0), 1);
  assert.equal(some(5) - some(4), 1);
});

test("timer presets read as asked, in the order given", async () => {
  const { card } = makeHatch({ show_timer: true, timer_entity: "timer.t", timer_presets: [30, 45, 60, 90, 120, 75] }, { states: { "timer.t": { state: "idle", attributes: {} } } });
  await card.updateComplete;
  assert.deepEqual([...card.shadowRoot.querySelectorAll(".timer-buttons button")].map((b) => b.textContent.trim()), ["30m", "45m", "1h", "1.5h", "2h", "1h15m"]);
});

test("an icon without actions is not a button", async () => {
  const none = { action: "none" };
  for (const layout of ["vertical", "horizontal"]) {
    const { card, calls } = makeHatch({ layout, tap_action: none, hold_action: none });
    await card.updateComplete;
    const icon = $(card, ".icon-container");
    assert.equal(icon.getAttribute("role"), "img");
    pointer(icon, "pointerdown", 5, 5);
    pointer(icon, "pointerup", 5, 5);
    await idle(card);
    assert.equal(calls.length, 0);
    const other = makeHatch({ layout }).card;
    await other.updateComplete;
    assert.equal($(other, ".icon-container").getAttribute("role"), "button");
  }
});
