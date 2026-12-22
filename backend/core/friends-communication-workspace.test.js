"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../../friends.html"), "utf8");

test("Communication workspace exposes real destinations for its primary actions", () => {
  const actions = [
    ["Private messages", "messages", "conversationList"],
    ["Group chats", "messages", "groupChatForm"],
    ["Audio & video calls", "messages", "callControls"],
    ["Recent calls", "messages", "callHistoryPanel"],
    ["Friends & requests", "friends", "friendPeopleSearchForm"],
    ["Communities & channels", "channels", "createChannelForm"],
    ["Privacy & safety", "work", "privacySettingsForm"],
    ["Message search & saved controls", "messages", "messageSearchQuery"]
  ];
  for (const [label, dashboard, target] of actions) {
    assert.match(html, new RegExp('data-dashboard-target="' + dashboard + '"[^>]*data-(?:scroll-to|trigger-click)="[^"]*"|data-dashboard-target="' + dashboard + '"[^>]*data-scroll-to="' + target + '"'));
    assert.ok(html.includes('id="' + target + '"'), label + " must point to an existing destination");
  }
});

test("Communication launchpad navigation is handled by the dashboard router", () => {
  assert.ok(html.includes(".communication-panel [data-dashboard-target]"));
  assert.match(html, /window\.requestAnimationFrame\(\(\)=>\{/);
  assert.match(html, /data-communication-share/);
  assert.match(html, /navigator\.share/);
});

test("people search results offer direct message, audio call, video call and friend actions", () => {
  assert.match(html, /people-search-result/);
  assert.match(html, /💬 Message/);
  assert.match(html, /📞 Audio call/);
  assert.match(html, /🎥 Video call/);
  assert.match(html, /request\("\/api\/social\/conversations",\{method:"POST",body:JSON\.stringify\(\{participantIds:\[person\.id\]\}\)\}\)/);
  assert.match(html, /audioCallButton\.click\(\)/);
  assert.match(html, /videoCallButton\.click\(\)/);
});

test("video cards display creator identity, playable video and engagement controls", () => {
  assert.match(html, /video-creator-line/);
  assert.match(html, /video-creator-avatar/);
  assert.match(html, /short-video-player/);
  assert.match(html, /video\.poster=poster/);
  assert.match(html, /Comments · /);
  assert.match(html, /♡ Like/);
  assert.match(html, /Watch later/);
  assert.match(html, /post-media/);
});
