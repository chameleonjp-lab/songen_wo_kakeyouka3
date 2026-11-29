import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { createMatch, DEFAULT_STAGE, resolveMatch, stepMatch, toSnapshot, totalMatchScore } from "../game/rules.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/unmarked-rules.json", import.meta.url)));
const registered = [
  { name: "Left", faceId: 12, seatKey: "not game state" },
  { name: "Right", faceId: 13, seatKey: "not game state" },
];
const start = () => createMatch({ matchId: "fixture", players: registered });

function fixtureInput(scenario, tick) {
  return [0, 1].map((seat) => Object.assign({}, ...scenario.inputs
    .filter(({ seat: owner, from, to }) => owner === seat && tick >= from && tick <= to)
    .map(({ input }) => input)));
}

function fixtureStart(scenario) {
  const state = start();
  if (scenario.setup !== "crossedFists") return state;
  state.players[0].parts.rightArm = { damage: 2, broken: true };
  state.players[1].parts.leftArm = { damage: 2, broken: true };
  state.projectiles = [0, 1].map((owner) => {
    const target = 1 - owner;
    const dir = owner === 0 ? 1 : -1;
    const startX = state.players[target].x - dir * 2;
    return {
      id: owner + 1, owner, target, type: "fist", height: "mid", dir,
      startX, endX: startX + dir * 144, previousX: startX, currentX: startX,
      y: state.players[owner].y, createdAt: 0, durationMs: 500, progress: 0,
    };
  });
  state.nextProjectileId = 3;
  return state;
}

const tidy = (value) => Math.round(value * 1e6) / 1e6;

function compareObservation(state, original, tick) {
  assert.equal(state.tick, tick);
  assert.equal(tidy(state.simulationTimeMs), tick === 10800 ? 180000 : original.simulationTimeMs);
  assert.deepEqual(state.players.map((fighter) => ({
    x: tidy(fighter.x),
    y: tidy(fighter.y),
    posture: fighter.posture,
    stamina: fighter.stamina,
    guardArm: fighter.guardArm,
    damage: Object.values(fighter.parts).map((part) => part.damage),
  })), original.players.map(player => player.posture === "crouch"
    ? { ...player, y: fixture.stage.groundY + 34 } : player));
  assert.deepEqual(state.projectiles.map((projectile) => ({
    owner: projectile.owner,
    height: projectile.height,
    x: tidy(projectile.currentX),
    y: tidy(projectile.y),
  })), original.projectiles.map(projectile => ({
    ...projectile,
    // The online game uses the pose at launch, including the first tick after a pose change.
    y: { high: fixture.stage.groundY - 38, mid: fixture.stage.hitY.mid, low: fixture.stage.hitY.low }[projectile.height],
  })));

  if (!original.final) {
    assert.equal(state.final, null);
    const seconds = Math.floor(tick / 60);
    assert.deepEqual(state.statsBySeat, original.statsBySeat.map(stats => ({
      ...stats, elapsedSec: seconds, score: stats.score + 10 * (stats.elapsedSec - seconds),
    })));
    return;
  }

  assert.deepEqual(state.final.outcomeBySeat, original.final.outcomeBySeat);
  assert.deepEqual(state.final.scoreBySeat, original.final.scoreBySeat);
  assert.equal(state.final.elapsedSec, original.final.elapsedSec);
  // The original page overwrites only the displayed provisional score on the winning tick.
  assert.deepEqual(state.statsBySeat, original.statsBySeat.map((stats, seat) => ({
    ...stats, score: original.final.scoreBySeat[seat], elapsedSec: original.final.elapsedSec,
  })));
}

test("uses the fixed WebKit stage measured in a 390×844 viewport", () => {
  const { width, height, groundY, floorY } = fixture.stage;
  assert.deepEqual(DEFAULT_STAGE, { width, height, groundY, floorY });
  const state = start();
  assert.deepEqual(state.stage, DEFAULT_STAGE);
  assert.equal(state.players[0].y, fixture.stage.hitY.mid);
  assert.equal(state.players[0].partPositions.head.y, fixture.stage.hitY.high);
  assert.equal(state.players[0].partPositions.leftFoot.y, fixture.stage.hitY.low);
  assert.equal(state.players[0].partPositions.leftArm.x - state.players[0].x, fixture.stage.hitXOffset.leftArm);
  assert.equal(state.players[1].partPositions.rightArm.x - state.players[1].x, fixture.stage.hitXOffset.rightArm);
});

for (const scenario of fixture.scenarios) {
  // These two original scenarios are exercised below with the revised geometry.
  if (scenario.name.startsWith("low punches") || scenario.name.startsWith("jump and punch together")) continue;
  test(`matches original 060b251 in WebKit for ${scenario.name}`, () => {
    let state = fixtureStart(scenario);
    const ending = scenario.observations.at(-1);
    const isTimeout = ending.tick === 10801;
    const expected = new Map(scenario.observations.map((original) => [original.tick, original]));
    if (isTimeout) {
      // Original cumulative addition runs one tick over 180 seconds. Online ends at exactly 10,800.
      assert.equal(expected.get(10800).final, null);
      expected.set(10800, ending);
    }
    const events = [];
    const lastTick = isTimeout ? 10800 : ending.tick;
    for (let tick = 1; tick <= lastTick; tick += 1) {
      const next = stepMatch(state, fixtureInput(scenario, tick));
      state = next.state;
      events.push(...next.events);
      // The last arm is already within reach here because it now moves to the front.
      if (scenario.name.startsWith("crouching exposes limbs") && tick === 621) {
        assert.equal(state.players[1].parts.rightArm.damage, 1);
        assert.equal(state.projectiles.length, 0);
      } else if (expected.has(tick)) {
        compareObservation(state, expected.get(tick), tick);
      }
    }
    if (isTimeout) assert.equal(state.final.reason, "timeout");
    if (scenario.setup === "crossedFists") {
      assert.equal(state.final.reason, "double-heart");
      assert.deepEqual(events.filter(({ type }) => type === "heart").map(({ seat }) => seat), [0, 1]);
    }
    if (scenario.name.includes("remaining guard")) {
      assert.equal(state.final.reason, "heart");
      assert.equal(events.filter(({ type }) => type === "guard").length, 1);
      assert.equal(events.filter(({ type }) => type === "heart").length, 1);
    }
    if (scenario.name.includes("fists cancel")) assert.equal(events.filter(({ type }) => type === "clash").length, 1);
    assert.equal(new Set(events.map(({ id }) => id)).size, events.length);
    if (state.final) assert.deepEqual(stepMatch(state, [{ attackPressed: true }, {}]), { state, events: [] });
  });
}

test("holding outward at either wall leaves a distant opponent free to move", () => {
  for (const seat of [0, 1]) {
    let state = start();
    const other = 1 - seat;
    const otherStart = state.players[other].x;
    const inputs = [{ left: true }, { right: true }];
    inputs[other] = {};
    for (let tick = 0; tick < 120; tick++) state = stepMatch(state, inputs).state;
    assert.equal(state.players[seat].x, seat === 0 ? 54 : DEFAULT_STAGE.width - 54);
    assert.equal(state.players[other].x, otherStart);

    inputs[other] = other === 0 ? { left: true } : { right: true };
    state = stepMatch(state, inputs).state;
    assert.ok(other === 0 ? state.players[other].x < otherStart : state.players[other].x > otherStart);
  }
});

test("runs without browser globals and keeps every detail needed to resume in JSON", () => {
  assert.equal(typeof document, "undefined");
  const scenario = fixture.scenarios[0];
  let state = start();
  for (let tick = 1; tick <= 118; tick += 1) state = stepMatch(state, fixtureInput(scenario, tick)).state;

  const serialized = JSON.stringify(toSnapshot(state));
  assert.equal(serialized.includes("seatKey"), false);
  assert.equal(state.players[1].guardArm, "rightArm");
  assert.equal(state.projectiles.length, 1);
  assert.ok(state.players[0].staminaCarry > 0);

  const input = fixtureInput(scenario, 119);
  const first = stepMatch(state, input);
  assert.equal(JSON.stringify(state), serialized);
  const snapshot = toSnapshot(state);
  snapshot.players[1].parts.leftArm.damage = 0;
  snapshot.projectiles[0].currentX = 123;
  snapshot.statsBySeat[0].attacks = 0;
  assert.equal(JSON.stringify(state), serialized);

  let restored = JSON.parse(serialized);
  for (let tick = 119; tick <= 177; tick += 1) {
    const original = tick === 119 ? first : stepMatch(state, fixtureInput(scenario, tick));
    const resumed = stepMatch(restored, fixtureInput(scenario, tick));
    assert.deepEqual(resumed, original);
    state = original.state;
    restored = resumed.state;
  }
  assert.deepEqual(toSnapshot(restored), toSnapshot(state));
});

test("keeps exact negative scores and omits scores for interrupted games", () => {
  const state = start();
  const stats = {
    ...state.statsBySeat[0],
    attacks: 4,
    guardSuccess: 2,
    enemyPartsBroken: 3,
    playerPartsBroken: 2,
    enemyHeadBroken: 1,
    playerHeadBroken: 1,
    enemyBrokenPartHits: 4,
    playerBrokenPartHits: 1,
  };
  assert.equal(totalMatchScore(stats, true, 25), 6370);
  assert.equal(totalMatchScore(state.statsBySeat[0], false, 180), -1800);

  const next = stepMatch(state, [{ attackPressed: true }, {}]).state;
  assert.deepEqual(resolveMatch(next, "forfeit", ["loss", "win"]).scoreBySeat, [-40, 4990]);
  assert.deepEqual(resolveMatch(next, "interrupted", ["interrupted", "interrupted"]).scoreBySeat, [null, null]);
  assert.equal(next.final, null);
});

test("charges each elapsed second exactly once at all 180 whole-second boundaries", () => {
  let state = start();
  for (let tick = 1; tick <= 10800; tick++) {
    state = stepMatch(state).state;
    if (tick % 60 > 1 && tick % 60 < 59) continue;
    const expected = Math.ceil(tick / 60);
    assert.equal(state.statsBySeat[1].elapsedSec, Math.floor(tick / 60));
    const result = resolveMatch(state, "forfeit", ["win", "loss"]);
    assert.equal(result.elapsedSec, expected);
    assert.equal(result.scoreBySeat[1], -10 * expected);
  }
});

test("launches the fist from the current pose on landing, crouching and standing up", () => {
  for (const seat of [0, 1]) {
    function act(state, input) {
      const inputs = [{}, {}];
      inputs[seat] = input;
      return stepMatch(state, inputs).state;
    }
    let airborne = act(start(), { jumpPressed: true });
    while (act(airborne, {}).players[seat].posture === "jump") airborne = act(airborne, {});
    const starts = [
      [airborne, { attackPressed: true }, "stand", "mid", "heart"],
      [start(), { crouch: true, attackPressed: true }, "crouch", "low", "heart"],
      [act(start(), { crouch: true }), { attackPressed: true }, "stand", "mid", "heart"],
    ];
    for (const [state, input, posture, height, origin] of starts) {
      const shot = act(state, input);
      assert.equal(shot.players[seat].posture, posture);
      assert.equal(shot.projectiles[0].height, height);
      assert.equal(shot.projectiles[0].y, shot.players[seat].partPositions[origin].y);
    }
  }
});

function fightFrom(attacker) {
  const defender = 1 - attacker;
  let state = start();
  return {
    get target() { return state.players[defender]; },
    get state() { return state; },
    step(attack = {}, defense = {}) {
      const inputs = attacker === 0 ? [attack, defense] : [defense, attack];
      const next = stepMatch(state, inputs);
      state = next.state;
      return next.events;
    },
    punch(attack, defense) {
      const events = this.step({ ...attack, attackPressed: true }, defense);
      for (let tick = 0; tick < 60; tick++) events.push(...this.step(attack, defense));
      return events.find(({ type }) => type === "hit" || type === "heart");
    },
  };
}

test("feet sit under the heart and a surviving foot uses the forward hit position", () => {
  for (const attacker of [0, 1]) {
    const fight = fightFrom(attacker);
    const direction = attacker === 0 ? -1 : 1;
    const front = attacker === 0 ? "leftFoot" : "rightFoot";
    const back = attacker === 0 ? "rightFoot" : "leftFoot";
    assert.equal(fight.target.partPositions[front].x, fight.target.x + direction * 19);
    assert.equal(fight.target.partPositions[back].x, fight.target.x - direction * 19);

    for (const part of [front, front, back, back]) {
      const hit = fight.punch({ crouch: true }, {});
      assert.equal(hit.part, part);
      assert.equal(hit.x, fight.target.x + direction * 19);
      if (part === front && fight.target.parts[front].broken) {
        assert.equal(fight.target.partPositions[back].x, hit.x);
        const oldX = fight.target.x;
        fight.step({}, { [attacker === 0 ? "right" : "left"]: true, jumpPressed: true });
        assert.ok(Math.abs(Math.abs(fight.target.x - oldX) - 112 / 120) < 0.000001);
        assert.equal(fight.target.posture, "stand");
      }
    }
    const oldX = fight.target.x;
    fight.step({}, { [attacker === 0 ? "right" : "left"]: true, jumpPressed: true });
    assert.equal(fight.target.x, oldX);
    assert.equal(fight.target.posture, "stand");
  }
});

test("a crouching fighter exposes the last arm at the forward position after both feet break", () => {
  for (const attacker of [0, 1]) {
    const fight = fightFrom(attacker);
    const direction = attacker === 0 ? -1 : 1;
    const front = attacker === 0 ? "leftArm" : "rightArm";
    const back = attacker === 0 ? "rightArm" : "leftArm";
    fight.target.parts[front] = { damage: 2, broken: true };
    fight.target.parts.leftFoot = { damage: 2, broken: true };
    fight.step({}, { crouch: true });
    assert.equal(fight.target.partPositions[back].x, fight.target.x - direction * 38);

    fight.target.parts.rightFoot = { damage: 2, broken: true };
    fight.step();
    assert.equal(fight.target.partPositions[back].x, fight.target.x - direction * 38);
    fight.step({}, { crouch: true });
    assert.equal(fight.target.partPositions[back].x, fight.target.x + direction * 38);
    assert.equal(fight.target.guardArm, null);

    for (const damage of [1, 2]) {
      const hit = fight.punch({ crouch: true }, { crouch: true });
      assert.equal(hit.part, back);
      assert.equal(hit.x, fight.target.x + direction * 38);
      assert.equal(fight.target.parts[back].damage, damage);
      assert.equal(fight.state.final, null);
    }
    const finalHit = fight.punch({ crouch: true }, { crouch: true });
    assert.equal(finalHit.type, "heart");
    assert.equal(fight.state.final.outcomeBySeat[attacker], "win");
  }
});

test("impact effects follow the defender on the tick they change posture", () => {
  for (const seat of [0, 1]) {
    const target = 1 - seat;
    const front = seat === 0 ? "left" : "right";
    for (const [before, input, attack, expected] of [
      ["stand", { jumpPressed: true }, "mid", front + "Foot"],
      ["landing", {}, "low", front + "Foot"],
      ["stand", { crouch: true }, "low", front + "Arm"],
      ["crouch", {}, "mid", front + "Arm"],
    ]) {
      let state = start();
      const inputs = [{}, {}];
      inputs[target] = { jumpPressed: before === "landing", crouch: before === "crouch" };
      state = stepMatch(state, inputs).state;
      if (before === "landing") {
        while (stepMatch(state).state.players[target].posture === "jump") state = stepMatch(state).state;
      }
      const offset = expected.endsWith("Foot") ? 19 : 38;
      const x = state.players[target].x - (seat === 0 ? 1 : -1) * offset;
      const y = state.stage.groundY + (attack === "low" ? 34 : 0);
      state.projectiles = [{ id: 1, type: "fist", owner: seat, target, height: attack, startX: x, endX: x,
        currentX: x, y, dir: seat === 0 ? 1 : -1, createdAt: state.simulationTimeMs, durationMs: 500 }];
      inputs[target] = input;
      const next = stepMatch(state, inputs);
      const hit = next.events.find(e => e.type === "hit");
      assert.equal(hit?.part, expected);
      assert.deepEqual({ x: hit.x, y: hit.y }, next.state.players[target].partPositions[expected]);
    }
  }
});

test("a guard on its last tick shows the blocking arm at the impact point", () => {
  for (const seat of [0, 1]) {
    const fight = fightFrom(seat);
    const punch = fight.step({ crouch: true, attackPressed: true }, { crouch: true, guardPressed: true });
    assert.ok(punch.some(e => e.type === "attack"));
    const guardArm = fight.target.guardArm;
    const fist = fight.state.projectiles[0];
    const position = fight.target.partPositions[guardArm];
    fight.target.guardUntil = fight.state.simulationTimeMs + 1000 / 60;
    fist.startX = fist.endX = fist.currentX = position.x;
    const guard = fight.step({}, { crouch: true }).find(e => e.type === "guard");
    assert.equal(guard?.part, guardArm);
    assert.equal(fight.target.guardArm, guardArm);
    assert.deepEqual({ x: guard.x, y: guard.y }, fight.target.partPositions[guardArm]);
    fight.step();
    assert.equal(fight.target.guardArm, null);
  }
});

test("all nine attacking and defending poses use the visible rows from both seats", () => {
  const poses = ["stand", "crouch", "jump"];
  const expected = [
    ["Arm", null, "Foot"],
    ["Foot", "Arm", null],
    ["head", null, "Arm"],
  ];
  for (const seat of [0, 1]) {
    const front = seat === 0 ? "left" : "right";
    for (const [a, attack] of poses.entries()) {
      for (const [d, defense] of poses.entries()) {
        const fight = fightFrom(seat);
        const events = [];
        for (let tick = 0; tick < 40; tick++) {
          const pose = value => ({ jumpPressed: tick === 0 && value === "jump", crouch: value === "crouch" });
          const frame = fight.step({ ...pose(attack), attackPressed: tick === 0 }, pose(defense));
          events.push(...frame);
          const hit = frame.find(e => e.type === "hit");
          if (hit) assert.deepEqual({ x: hit.x, y: hit.y }, fight.target.partPositions[hit.part]);
        }
        const part = expected[a][d];
        const outcome = events.filter(e => ["miss", "hit", "heart"].includes(e.type));
        assert.equal(outcome.length, 1);
        assert.equal(outcome[0].part ?? null, part === "Arm" || part === "Foot" ? front + part : part,
          `seat ${seat}: ${attack} vs ${defense}`);
      }
    }
  }
});

test("jump punches break a standing head on the third hit and score subsequent head hits", () => {
  for (const seat of [0, 1]) {
    const fight = fightFrom(seat);
    for (let hit = 1; hit <= 4; hit++) {
      const events = fight.step({ jumpPressed: true, attackPressed: true });
      for (let tick = 0; tick < 60; tick++) events.push(...fight.step());
      assert.equal(fight.target.parts.head.damage, Math.min(3, hit));
      assert.equal(fight.target.parts.head.broken, hit >= 3);
      assert.equal(events.some(e => e.type === "break"), hit === 3);
      assert.equal(events.some(e => e.type === "brokenPartHit"), hit === 4);
    }
    assert.equal(fight.state.statsBySeat[seat].enemyHeadBroken, 1);
    assert.equal(fight.state.statsBySeat[seat].enemyBrokenPartHits, 1);
  }
});

function stranded(gap) {
  const state = start();
  state.players[0].x = 54;
  state.players[1].x = 54 + gap;
  for (const fighter of state.players) {
    for (const foot of ["leftFoot", "rightFoot"]) fighter.parts[foot] = { damage: 2, broken: true };
  }
  return state;
}

test("the points countdown starts only when neither immobile fighter can reach any target", () => {
  const mobile = stranded(240);
  mobile.players[1].parts.leftFoot = { damage: 1, broken: false };
  assert.equal(stepMatch(mobile).state.scoreDecisionTick, null);

  for (const seat of [0, 1]) {
    const atEdge = stranded(226);
    const target = atEdge.players[1 - seat];
    target.parts[seat === 0 ? "leftArm" : "rightArm"] = { damage: 2, broken: true };
    const inputs = [{}, {}];
    inputs[seat] = { crouch: true, attackPressed: true };
    inputs[1 - seat] = { crouch: true };
    let frame = stepMatch(atEdge, inputs);
    assert.equal(frame.state.scoreDecisionTick, null);
    inputs[seat].attackPressed = false;
    while (frame.state.projectiles.length) frame = stepMatch(frame.state, inputs);
    assert.ok(frame.events.some(e => e.type === "hit"));
  }
  assert.equal(stepMatch(stranded(226.01)).state.scoreDecisionTick, 301);
  for (const gap of [188, 188.01]) {
    const state = stranded(gap);
    state.players[0].parts.leftArm.broken = state.players[0].parts.rightArm.broken = true;
    assert.equal(stepMatch(state).state.scoreDecisionTick != null, gap > 188);
  }
});

test("five active seconds decide on pre-bonus scores, including negative scores and ties", () => {
  for (const [shots, outcomes] of [
    [[1, 3], ["win", "loss"]], [[3, 1], ["loss", "win"]], [[1, 1], ["draw", "draw"]],
  ]) {
    let state = stranded(250);
    state.statsBySeat.forEach((stats, seat) => { stats.attacks = shots[seat]; });
    for (let t = 1; t <= 301; t++) {
      state = stepMatch(state).state;
      if (t === 100) state = JSON.parse(JSON.stringify(state));
      if (t <= 300) {
        assert.equal(state.final, null);
        assert.equal(Math.ceil((state.scoreDecisionTick - t) / 60), 5 - Math.floor((t - 1) / 60));
      }
    }
    assert.equal(state.final.reason, "points");
    assert.deepEqual(state.final.outcomeBySeat, outcomes);
    assert.deepEqual(state.final.scoreBySeat, shots.map((n, seat) => -30 * n - 60 + (outcomes[seat] === "win" ? 5000 : 0)));
    assert.equal(stepMatch(state).state, state);
  }
});

test("a last-second deadlock gets all five counts and a whiff does not restart them", () => {
  let state = stranded(250);
  state.tick = 10799;
  state.simulationTimeMs = state.tick * 1000 / 60;
  for (let i = 0; i <= 300; i++) {
    state = stepMatch(state, [{ attackPressed: i === 299 }, {}]).state;
    if (i < 300) assert.equal(state.final, null);
  }
  assert.equal(state.final.elapsedSec, 185);
  assert.deepEqual(state.final.outcomeBySeat, ["loss", "win"]);
});
