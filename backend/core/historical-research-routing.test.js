"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  taskNeedsLiveResearch,
  buildResponseQualityInstruction
} = require("./agent-response-policy");

test("historical ruler and succession questions require live research", () => {
  for (const question of [
    "Mbwira abami bayoboye mu Rwanda n'uko bakurikiranye",
    "Ni uruhe rutonde rw'abami b'u Rwanda?",
    "Amateka y'abami b'u Rwanda",
    "List of kings of Rwanda in chronological order",
    "Who ruled Rwanda before the colonial period?",
    "Explain the royal succession of Rwanda",
    "Liste des rois du Rwanda"
  ]) {
    assert.equal(taskNeedsLiveResearch(question), true, question);
  }
});

test("ordinary non-historical questions do not trigger ruler research", () => {
  for (const question of [
    "What is a monarchy?",
    "Explain photosynthesis",
    "Muraho, amakuru?",
    "Write a birthday message"
  ]) {
    assert.equal(taskNeedsLiveResearch(question), false, question);
  }
});

test("response policy forbids invented rulers, reign dates, and achievements", () => {
  const instruction = buildResponseQualityInstruction(
    "rw",
    "Mbwira abami bayoboye mu Rwanda n'uko bakurikiranye"
  );
  assert.match(instruction, /historical rulers, dynasties, and succession lists/i);
  assert.match(instruction, /Never invent monarchs, reign dates, achievements/i);
  assert.match(instruction, /oral tradition and disputed chronology/i);
});
