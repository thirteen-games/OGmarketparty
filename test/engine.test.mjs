import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, FLAG } from '../src/engine.js';
import { collectProbability, oddsLabel } from '../src/odds.js';
import { BOT_LEVELS, botTakeTurn } from '../src/bot.js';
import {
  MASCOTS, TICKETS, SPELLS, CONFIG, ROGUE, ROGUE_DIFFICULTIES, START_STEP, NEWS_TABLE,
  epLevelFor, ticketById, ticketTier, ticketsForTier, spellById, SPELL_TYPES, PAYOUT_RATIOS,
} from '../src/data.js';

test('new game starts with prototype defaults', () => {
  const g = new Game({ mode: 2, seed: 1 });
  for (const m of MASCOTS) assert.equal(g.steps[m.id], START_STEP);
  for (const p of g.players) {
    assert.equal(p.coins, CONFIG.startingCoins);
    assert.equal(p.ep, 0);
    assert.equal(p.tickets.length, 4);
    assert.equal(p.spells.length, 2);
    assert.notEqual(p.spells[0], p.spells[1]);
  }
  // classic modes field 4 of the 5 mascots, in display order
  assert.equal(g.activeMascots.length, 4);
  const order = (id) => MASCOTS.findIndex((m) => m.id === id);
  assert.deepEqual([...g.activeMascots].sort((a, b) => order(a) - order(b)), g.activeMascots);
  // one ticket offer per fielded mascot, in roster order
  for (let i = 0; i < 4; i++) {
    assert.equal(Math.floor(g.players[0].tickets[i] / 100), g.activeMascots[i]);
  }
  // different seeds bench different mascots
  const benched = new Set();
  for (let seed = 0; seed < 30; seed++) {
    const gg = new Game({ mode: 1, seed });
    for (const m of MASCOTS) if (!gg.isActive(m.id)) benched.add(m.id);
  }
  assert.ok(benched.size >= 4, `expected varied benching, saw ${[...benched]}`);
});

test('EP level thresholds match the workbook', () => {
  assert.equal(epLevelFor(0), 1);
  assert.equal(epLevelFor(29), 1);
  assert.equal(epLevelFor(30), 2);
  assert.equal(epLevelFor(80), 3);
  assert.equal(epLevelFor(200), 4);
  assert.equal(epLevelFor(499), 4);
  assert.equal(epLevelFor(500), 5);
});

test('every mascot has exactly 10 equally likely rolls', () => {
  for (const m of MASCOTS) assert.equal(m.rolls.length, 10);
});

test('ticket data is complete: 6 mascots x 6 tiers, plus 10 short-step Legendaries', () => {
  assert.equal(TICKETS.length, 46);
  assert.equal(new Set(TICKETS.map((t) => t.id)).size, TICKETS.length);
  for (const t of TICKETS) {
    assert.ok(t.cost > 0 && t.reward > 0);
    assert.equal(Math.floor(t.id / 100), t.mascotId);
    assert.ok(PAYOUT_RATIOS[t.cost] > 0, `no payout ratio for cost ${t.cost}`);
  }
  for (const m of MASCOTS) {
    for (const tier of [1, 2, 3, 4, 5]) assert.equal(ticketsForTier(m.id, tier).length, 1);
    const legends = ticketsForTier(m.id, 10);
    assert.equal(legends.length, m.id === 1 || m.id === 3 ? 2 : 3, `${m.name} legendaries`);
    for (const t of legends) assert.equal(t.rarity, 'Legendary');
  }
});

test('short-step Legendaries: one roll forced the right way always pays', () => {
  for (const t of TICKETS.filter((x) => x.rarity === 'Legendary' && x.cost < 10)) {
    const m = MASCOTS.find((x) => x.id === t.mascotId);
    const targets = [t.target1, t.target2].filter((o) => o !== null);
    // every direction the ticket bets on: a roll forced that way hits a target
    for (const dir of new Set(targets.map(Math.sign))) {
      for (const face of m.rolls.filter((r) => Math.sign(r) === dir)) {
        assert.ok(targets.some((o) => Math.sign(o) === dir && Math.abs(face) >= Math.abs(o)),
          `ticket ${t.id}: a ${face} misses`);
      }
    }
  }
});

test('shop: every mascot Legendary can be offered, and one mascot never shows a ticket twice', () => {
  const seen = new Set();
  for (let seed = 0; seed < 60; seed++) {
    const g = new Game({ mode: 1, seed });
    g.players[0].ep = 600; // level 5: Legendary weight is highest
    for (let i = 0; i < 20; i++) {
      g.refreshTickets(0, { free: true });
      const offers = g.players[0].tickets.filter(Boolean);
      assert.equal(new Set(offers).size, offers.length, `seed ${seed}: duplicate offer ${offers}`);
      for (const id of offers) {
        const t = ticketById(id);
        assert.ok(t, `seed ${seed}: unknown ticket ${id}`);
        if (t.rarity === 'Legendary') seen.add(id);
      }
    }
  }
  const active = new Set();
  for (const t of TICKETS) if (t.rarity === 'Legendary') active.add(t.id);
  // classic games field 4 of the 6 mascots, so sweep enough seeds to see them all
  assert.deepEqual([...seen].sort(), [...active].sort());
});

test('buying a ticket places EP at mascot step + offsets and charges coins', () => {
  const g = new Game({ mode: 1, seed: 42 });
  const p = g.players[0];
  p.tickets[0] = 105; // Mousey epic: +2 and -2, cost 5
  const reward = ticketById(105).reward;
  const res = g.buyTicket(0, 0);
  assert.ok(res.ok);
  assert.equal(p.coins, CONFIG.startingCoins - 5);
  assert.equal(p.board[1][52], reward);
  assert.equal(p.board[1][48], reward);
  // one purchase per slot per round
  const again = g.buyTicket(0, 0);
  assert.equal(again.ok, false);
});

test('cannot buy a ticket without enough coins', () => {
  const g = new Game({ mode: 1, seed: 7 });
  g.players[0].coins = 0;
  g.players[0].tickets[0] = 101;
  assert.equal(g.buyTicket(0, 0).ok, false);
});

test('mascot collects EP it passes over, exclusive of start, inclusive of end', () => {
  const g = new Game({ mode: 1, seed: 3 });
  const p = g.players[0];
  p.board[1] = { 50: 10, 51: 20, 53: 30, 54: 40 };
  // force Mousey to roll +3: stub the rng draw
  g.rollForMascot = (m) => (m.id === 1 ? 3 : 0);
  const events = g.roll();
  // start step 50 not collected; 51..53 collected; 54 beyond
  assert.equal(p.board[1][50], 10);
  assert.equal(p.board[1][54], 40);
  assert.equal(p.ep, 50);
  const collects = events.filter((e) => e.type === 'collect');
  assert.deepEqual(collects.map((e) => e.step).sort(), [51, 53]);
});

test('downward moves collect too', () => {
  const g = new Game({ mode: 1, seed: 3 });
  g.activeMascots = [1, 2, 3, 4]; // pin the roster: the test rolls mascot 2
  const p = g.players[0];
  p.board[2] = { 44: 25, 50: 5 };
  g.rollForMascot = (m) => (m.id === 2 ? -6 : 0);
  g.roll();
  assert.equal(p.ep, 25);
  assert.equal(p.board[2][50], 5);
});

test('frozen mascot does not move or collect', () => {
  const g = new Game({ mode: 1, seed: 9 });
  g.flags[3] = FLAG.FREEZE;
  g.updateNews = () => {}; // keep random news from re-arming flags after the roll
  g.roll();
  assert.equal(g.steps[3], START_STEP);
  assert.equal(g.lastRolls[3], 0);
  assert.equal(g.flags[3], FLAG.NONE); // flag consumed
});

test('up-only flag forces a positive roll and is reported on the event', () => {
  for (let seed = 0; seed < 25; seed++) {
    const g = new Game({ mode: 1, seed });
    g.activeMascots = [1, 2, 3, 4]; // pin the roster: this test drives Bizarro
    g.flags[2] = FLAG.UP;
    const events = g.roll();
    assert.ok(g.lastRolls[2] > 0, `seed ${seed} rolled ${g.lastRolls[2]}`);
    const e = events.find((ev) => ev.type === 'roll' && ev.mascotId === 2);
    assert.equal(e.flag, FLAG.UP);
  }
});

test('coins increment with interest capped at 5', () => {
  const g = new Game({ mode: 1, seed: 5 });
  const p = g.players[0];
  p.coins = 12; // interest floor(12/5)=2
  g.roll();
  assert.equal(p.coins, 12 + CONFIG.coinsPerRound + 2);
  p.coins = 60; // interest capped at 5
  g.roll();
  assert.equal(p.coins, 60 + CONFIG.coinsPerRound + 5);
});

test('manual refresh costs 1 coin the first time each round, then 2', () => {
  const g = new Game({ mode: 1, seed: 11 });
  const p = g.players[0];
  const coins = p.coins;
  assert.equal(g.refreshCost(0), 1);
  assert.ok(g.refreshTickets(0).ok);
  assert.equal(p.coins, coins - 1);
  assert.equal(g.refreshCost(0), 2);
  assert.ok(g.refreshTickets(0).ok);
  assert.ok(g.refreshTickets(0).ok);
  assert.equal(p.coins, coins - 1 - 2 - 2); // never more than 2
  // rolling resets the first-refresh discount
  g.roll();
  assert.equal(g.refreshCost(0), 1);
  p.coins = 0;
  assert.equal(g.refreshTickets(0).ok, false);
});

test('1P game ends after 10 rounds', () => {
  const g = new Game({ mode: 1, seed: 2 });
  let events = [];
  for (let i = 0; i < CONFIG.onePlayerRounds; i++) events = g.roll();
  assert.ok(g.over);
  assert.ok(events.some((e) => e.type === 'gameover'));
  assert.equal(g.roll().length, 0); // no-op after game over
});

test('2P game ends when a player reaches the goal', () => {
  const g = new Game({ mode: 2, seed: 2 });
  g.players[1].ep = CONFIG.twoPlayerGoal;
  g.roll();
  assert.ok(g.over);
  assert.equal(g.winner, 1);
});

test('double spell caps the bonus at +50', () => {
  const g = new Game({ mode: 1, seed: 8 });
  const p = g.players[0];
  p.ep = 100;
  p.spells[0] = 151; // Double Mousey
  p.board[1][60] = 80;
  const res = g.castSpell(0, 0, 60);
  assert.ok(res.ok);
  assert.equal(p.board[1][60], 130); // 80*2=160 would exceed +50 cap
  assert.equal(p.ep, 100 - 10);
});

test('steal spell transfers up to 50 EP between boards', () => {
  const g = new Game({ mode: 2, seed: 8 });
  const [a, b] = g.players;
  a.ep = 100;
  a.spells[0] = 254; // Steal Bizarro
  b.board[2][40] = 30;
  const res = g.castSpell(0, 0, 40);
  assert.ok(res.ok);
  assert.equal(res.stolen, 30);
  assert.equal(a.board[2][40], 30);
  assert.equal(b.board[2][40], undefined);
});

test('halve spell never removes more than 50', () => {
  const g = new Game({ mode: 2, seed: 8 });
  const [a, b] = g.players;
  a.ep = 100;
  a.spells[0] = 152; // Halve Mousey
  b.board[1][55] = 200;
  g.castSpell(0, 0, 55);
  assert.equal(b.board[1][55], 150); // half would remove 100 -> capped at 50
});

test('move spell collects immediately when mascot is close enough', () => {
  const g = new Game({ mode: 1, seed: 8 });
  const p = g.players[0];
  p.ep = 100;
  p.spells[0] = 253; // Move EP 6 closer to Bizarro
  p.board[2][55] = 42; // Bizarro at 50, within 6
  const res = g.castSpell(0, 0, 55);
  assert.ok(res.ok);
  assert.equal(res.collected, 42);
  assert.equal(p.ep, 100 - 15 + 42);
});

test('move spell moves EP toward the mascot when out of range', () => {
  const g = new Game({ mode: 1, seed: 8 });
  const p = g.players[0];
  p.ep = 100;
  p.spells[0] = 153; // Move EP 2 closer to Mousey
  p.board[1][60] = 30;
  const res = g.castSpell(0, 0, 60);
  assert.equal(res.movedTo, 58);
  assert.equal(p.board[1][58], 30);
});

test('targeted spells refuse invalid steps', () => {
  const g = new Game({ mode: 1, seed: 8 });
  const p = g.players[0];
  p.ep = 100;
  p.spells[0] = 151;
  assert.equal(g.castSpell(0, 0, 60).ok, false); // no EP anywhere
  p.board[1][40] = 5;
  assert.equal(g.castSpell(0, 0, 41).ok, false); // wrong step
  assert.ok(g.castSpell(0, 0, 40).ok);
});

test('solo mode never offers opponent-targeting or freeze spells', () => {
  for (let seed = 0; seed < 40; seed++) {
    const g = new Game({ mode: 1, seed });
    g.players[0].ep = 600; // level 5 pool includes halve/steal/freeze weights
    g.refreshSpells(0);
    for (const id of g.players[0].spells) {
      const s = spellById(id);
      assert.ok(!s.targetsOpponent, `seed ${seed} offered opponent spell ${id}`);
      assert.notEqual(s.type, SPELL_TYPES.FREEZE, `seed ${seed} offered freeze ${id}`);
    }
  }
  // 2P still gets freeze at level 5
  let sawFreeze = false;
  for (let seed = 0; seed < 200 && !sawFreeze; seed++) {
    const g = new Game({ mode: 2, seed });
    g.players[0].ep = 600;
    g.refreshSpells(0);
    sawFreeze = g.players[0].spells.some((id) => spellById(id).type === SPELL_TYPES.FREEZE);
  }
  assert.ok(sawFreeze, '2P mode should still offer freeze spells');
});

test('alerts report "until the game ends" late in a 1P game', () => {
  const g = new Game({ mode: 1, seed: 5 });
  assert.equal(g.roundsLeft(), CONFIG.onePlayerRounds);
  assert.equal(g.alertOutlastsGame(), false);
  g.round = 8; // 2 rounds left, shorter than a 3-roll alert
  assert.equal(g.roundsLeft(), 2);
  assert.ok(g.alertOutlastsGame());
  g.news = [];
  g.rng = () => 0.01; // Mousey Oil Strike
  const events = [];
  g.drawNews(events);
  assert.match(events[0].message, /until the game ends/);
  // 2P games never say it
  const g2 = new Game({ mode: 2, seed: 5 });
  g2.round = 99;
  assert.equal(g2.alertOutlastsGame(), false);
});

test('news table matches spec: weights per mascot, 65% total', () => {
  const w = (id, dir) => NEWS_TABLE.find((r) => r.mascotId === id && r.direction === dir).weight;
  assert.deepEqual([w(1, 1), w(2, 1), w(3, 1), w(4, 1), w(5, 1), w(6, 1)], [8, 10, 5, 12, 8, 8]); // Oil Strike
  assert.deepEqual([w(1, -1), w(2, -1), w(3, -1), w(4, -1), w(5, -1), w(6, -1)], [8, 7, 5, 10, 7, 7]); // Earthquake
  // only fielded mascots can fire, so a 4-of-6 game stays near the original 65%
  assert.equal(NEWS_TABLE.reduce((s, r) => s + r.weight, 0), 95);
});

test('news draw activates an alert and wastes same-mascot draws', () => {
  const g = new Game({ mode: 1, seed: 1 });
  g.activeMascots = [1, 2, 3, 4]; // pin the roster for deterministic draws
  g.news = []; // clear any game-start alert
  for (const m of MASCOTS) g.flags[m.id] = FLAG.NONE;
  // r*100 = 1 -> first row: Mousey Oil Strike (weight 8)
  g.rng = () => 0.01;
  const ev1 = [];
  g.drawNews(ev1);
  assert.equal(g.news.length, 1);
  assert.equal(g.news[0].mascotId, 1);
  assert.equal(g.news[0].newsType, 'Oil Strike');
  assert.equal(g.flags[1], FLAG.UP);
  // Same draw again: Mousey already has an alert -> wasted
  const ev2 = [];
  g.drawNews(ev2);
  assert.equal(g.news.length, 1);
  assert.equal(ev2.length, 0);
  // r*100 = 12 -> Bizarro Oil Strike (8..18) -> second concurrent alert
  g.rng = () => 0.12;
  g.drawNews(ev2);
  assert.equal(g.news.length, 2);
  // A third mascot's alert stacks too — only per-mascot exclusivity limits alerts
  g.rng = () => 0.20; // Wolf Oil Strike (18..23)
  const ev3 = [];
  g.drawNews(ev3);
  assert.equal(g.news.length, 3);
  assert.equal(ev3.length, 1);
  // ...but repeat draws for any alerted mascot are still wasted
  g.drawNews(ev3);
  assert.equal(g.news.length, 3);
  assert.equal(ev3.length, 1);
  // r*100 = 70 -> beyond the 65% table: no alert
  g.news = [];
  g.rng = () => 0.70;
  const ev4 = [];
  g.drawNews(ev4);
  assert.equal(g.news.length, 0);
});

test('spell shop never offers a spell redundant with an active alert', () => {
  for (let seed = 0; seed < 30; seed++) {
    const g = new Game({ mode: 2, seed });
    g.news = [{ mascotId: 4, direction: 1, newsType: 'Oil Strike', count: 1 }];
    g.players[0].ep = 600; // level 5, where up/down spells are common
    for (let i = 0; i < 5; i++) {
      g.refreshSpells(0);
      assert.ok(!g.players[0].spells.includes(455), `seed ${seed}: offered Flixy-up during a Flixy Oil Strike`);
    }
  }
});

test('alerts last 3 rolls then expire', () => {
  const g = new Game({ mode: 1, seed: 1 });
  g.news = [{ mascotId: 3, direction: -1, newsType: 'Earthquake', count: 1 }];
  g.rng = () => 0.99; // no new draws
  g.updateNews([]);
  assert.equal(g.news[0].count, 2);
  assert.equal(g.flags[3], FLAG.DOWN);
  g.updateNews([]);
  assert.equal(g.news[0].count, 3);
  const endEvents = [];
  g.flags[3] = FLAG.DOWN; // as re-armed
  g.updateNews(endEvents);
  assert.equal(g.news.length, 0);
  assert.ok(endEvents.some((e) => e.type === 'newsEnd'));
  assert.equal(g.flags[3], FLAG.NONE);
});

test('a game can start with an alert already active', () => {
  let found = 0;
  for (let seed = 0; seed < 30; seed++) {
    const g = new Game({ mode: 1, seed });
    if (g.news.length > 0) {
      found++;
      assert.equal(g.news[0].count, 1);
      assert.ok(g.startEvents.some((e) => e.type === 'news'));
      assert.equal(g.flags[g.news[0].mascotId], g.news[0].direction);
    }
  }
  assert.ok(found > 5, `only ${found}/30 games started with news (expected ~65%)`);
});

test('board steps stay within 0..100', () => {
  const g = new Game({ mode: 1, seed: 4 });
  g.activeMascots = [1, 2, 3, 4]; // pin the roster: this test drives Bizarro
  g.steps[2] = 99;
  g.rollForMascot = (m) => (m.id === 2 ? 10 : 0);
  g.roll();
  assert.equal(g.steps[2], 100);
});

test('collectProbability matches hand-computed one-roll odds', () => {
  const wolf = MASCOTS.find((m) => m.name === 'Wolf');
  const mousey = MASCOTS.find((m) => m.name === 'Mousey');
  const bizarro = MASCOTS.find((m) => m.name === 'Bizarro');
  // Wolf down 1 in one roll: faces -1 and -2 hit -> 20%
  assert.ok(Math.abs(collectProbability(wolf, [-1], 1) - 0.2) < 1e-12);
  // Mousey up 1 in one roll: five positive faces -> 50%
  assert.ok(Math.abs(collectProbability(mousey, [1], 1) - 0.5) < 1e-12);
  // Bizarro +2/-2 in one roll: every face has |move| >= 2 -> 100%
  assert.ok(Math.abs(collectProbability(bizarro, [2, -2], 1) - 1) < 1e-12);
});

test('collectProbability respects a forced-direction alert', () => {
  const bizarro = MASCOTS.find((m) => m.name === 'Bizarro');
  // Down-only for 1 roll: an Up 1 bounty can't pay this roll
  assert.equal(collectProbability(bizarro, [1], 1, { direction: -1, rolls: 1 }), 0);
  // ...but a Down 1 bounty is guaranteed (all down faces are <= -4)
  assert.equal(collectProbability(bizarro, [-1], 1, { direction: -1, rolls: 1 }), 1);
  // After the alert expires the walk can recover: 2-roll horizon, 1-roll alert
  const p = collectProbability(bizarro, [1], 2, { direction: -1, rolls: 1 });
  assert.ok(p > 0 && p < 0.5, `expected partial recovery, got ${p}`);
});

test('collectProbability grows with the horizon', () => {
  const mousey = MASCOTS.find((m) => m.name === 'Mousey');
  let prev = 0;
  for (let n = 1; n <= 6; n++) {
    const p = collectProbability(mousey, [3], n);
    assert.ok(p >= prev && p <= 1);
    prev = p;
  }
});

test('odds horizon is a 4-roll window, shrinking at the end of 1P games', () => {
  const g = new Game({ mode: 1, seed: 6 });
  assert.equal(g.oddsHorizon(), 4);
  g.round = 8;
  assert.equal(g.oddsHorizon(), 2);
  g.round = 10;
  assert.equal(g.oddsHorizon(), 1);
  const g2 = new Game({ mode: 2, seed: 6 });
  g2.round = 30;
  assert.equal(g2.oddsHorizon(), 4);
});

test('oddsLabel buckets probabilities', () => {
  assert.equal(oddsLabel(0.9), 'Very Easy');
  assert.equal(oddsLabel(0.6), 'Easy');
  assert.equal(oddsLabel(0.45), 'Medium');
  assert.equal(oddsLabel(0.3), 'Hard');
  assert.equal(oddsLabel(0.1), 'Very Hard');
});

test('mascot display order is Mousey, Wolf, Flixy, Bizarro', () => {
  assert.deepEqual(MASCOTS.map((m) => m.name), ['Mousey', 'Wolf', 'Flixy', 'Bizarro', 'Lev', 'Joey']);
});

test('roguelike: starts with a 2-mascot choice; everything scopes to the roster', () => {
  const g = new Game({ mode: 'rogue', seed: 3 });
  assert.ok(g.rogue);
  assert.equal(g.activeMascots.length, 0);
  assert.equal(g.pendingChoice.length, 2);
  assert.notEqual(g.pendingChoice[0], g.pendingChoice[1]);
  assert.equal(g.roll().length, 0); // rolling is blocked until the choice is made
  assert.equal(g.chooseMascot(99).ok, false);
  const pick = g.pendingChoice[0];
  assert.ok(g.chooseMascot(pick).ok);
  assert.deepEqual(g.activeMascots, [pick]);
  // two ticket slots to start, both for the chosen mascot, locked slots refuse buys
  const offers = g.players[0].tickets.filter(Boolean);
  assert.equal(offers.length, 2);
  for (const id of offers) assert.equal(Math.floor(id / 100), pick);
  assert.equal(g.buyTicket(0, 3).ok, false);
  // spells are locked until the 2nd mascot joins
  assert.deepEqual(g.players[0].spells, [null, null]);
  assert.equal(g.castSpell(0, 0).ok, false);
  const rolls = g.roll().filter((e) => e.type === 'roll');
  assert.equal(rolls.length, 1);
  assert.equal(rolls[0].mascotId, pick);
});

test('roguelike: slots and spells grow with the roster; rarity unlocks by round', () => {
  const tierOf = (id) => ticketTier(ticketById(id));
  for (let seed = 0; seed < 25; seed++) {
    const g = new Game({ mode: 'rogue', seed });
    g.players[0].ep = 600; // level 5, where epic/legendary weights are highest
    g.chooseMascot(g.pendingChoice[0]);
    // one mascot, round 0: 2 distinct offers, nothing above Rare
    let offers = g.players[0].tickets.filter(Boolean);
    assert.equal(offers.length, 2);
    assert.equal(new Set(offers).size, 2, `seed ${seed}: ${offers}`);
    for (const id of offers) assert.ok(![4, 5, 10].includes(tierOf(id)), `seed ${seed}: high tier too early (${id})`);
    assert.equal(g.spellSlotCount(), 0);
    // two mascots: 3 offers and one spell slot (still round 0: no tier 4/5/10)
    g.pendingChoice = g.pickChoice();
    g.chooseMascot(g.pendingChoice[0]);
    offers = g.players[0].tickets.filter(Boolean);
    assert.equal(offers.length, 3);
    assert.equal(new Set(offers).size, 3, `seed ${seed} (2 mascots): ${offers}`);
    for (const id of offers) assert.ok(![4, 5, 10].includes(tierOf(id)), `seed ${seed}: high tier too early (${id})`);
    assert.equal(g.spellSlotCount(), 1);
    assert.notEqual(g.players[0].spells[0], null);
    assert.equal(g.players[0].spells[1], null);
    // three mascots: full 4 offers and both spell slots
    g.pendingChoice = g.pickChoice();
    g.chooseMascot(g.pendingChoice[0]);
    assert.equal(g.players[0].tickets.filter(Boolean).length, 4);
    assert.equal(g.spellSlotCount(), 2);
    assert.notEqual(g.players[0].spells[1], null);
    // round gates: Super Rare from the shop drawn at round 3, Epic at 6, Legendary at 9
    const tiersAt = (round) => {
      g.round = round;
      const seen = new Set();
      for (let i = 0; i < 40; i++) {
        g.refreshTickets(0, { free: true });
        for (const id of g.players[0].tickets.filter(Boolean)) seen.add(tierOf(id));
      }
      return seen;
    };
    const t2 = tiersAt(2);
    assert.ok(!t2.has(4) && !t2.has(5) && !t2.has(10), `seed ${seed}: high tier before R4 shop`);
    const t3 = tiersAt(3);
    assert.ok(!t3.has(5) && !t3.has(10), `seed ${seed}: epic/legendary before their rounds`);
    const t6 = tiersAt(6);
    assert.ok(!t6.has(10), `seed ${seed}: legendary before R10 shop`);
    const t9 = tiersAt(9);
    assert.ok(t9.has(10) || t9.has(5) || t9.has(4), `seed ${seed}: high tiers never appear at round 9`);
  }
});

test('roguelike: rolls come in draft order, matching the board lanes', () => {
  const g = new Game({ mode: 'rogue', seed: 7 });
  g.chooseMascot(g.pendingChoice[0]);
  g.activeMascots = [6, 2, 5]; // deliberately out of display order
  const rolls = g.roll().filter((e) => e.type === 'roll').map((e) => e.mascotId);
  assert.deepEqual(rolls, [6, 2, 5]);
});

test('roguelike: checkpoints end the run or grow the roster', () => {
  const g = new Game({ mode: 'rogue', seed: 4 });
  g.chooseMascot(g.pendingChoice[0]);
  g.roll();
  g.roll();
  g.players[0].ep = ROGUE.targets[3] - 1;
  g.roll();
  assert.ok(g.over);
  assert.equal(g.winner, false);
  assert.deepEqual(g.failedCheckpoint, { round: 3, target: ROGUE.targets[3] });

  const g2 = new Game({ mode: 'rogue', seed: 4 });
  const firstPick = g2.pendingChoice[0];
  g2.chooseMascot(firstPick);
  g2.roll();
  g2.roll();
  g2.players[0].ep = ROGUE.targets[3] + 50;
  g2.roll();
  assert.ok(!g2.over);
  assert.equal(g2.pendingChoice.length, 2);
  assert.ok(!g2.pendingChoice.includes(firstPick));
  g2.chooseMascot(g2.pendingChoice[1]);
  assert.equal(g2.activeMascots.length, 2);
  const counts = {};
  for (const id of g2.players[0].tickets.filter(Boolean)) {
    const m = Math.floor(id / 100);
    counts[m] = (counts[m] || 0) + 1;
  }
  assert.deepEqual(Object.values(counts).sort(), [1, 2]); // 3 slots: 1 each + 1 random
});

test('roguelike news: locked until round 8, forced first alert, one at a time', () => {
  for (let seed = 0; seed < 10; seed++) {
    const g = new Game({ mode: 'rogue', seed });
    g.chooseMascot(g.pendingChoice[0]);
    let firstAlertRound = null;
    for (let round = 1; round <= 12; round++) {
      g.players[0].ep = 5000; // sail through every gate
      const events = g.roll();
      if (g.pendingChoice) g.chooseMascot(g.pendingChoice[0]);
      if (firstAlertRound === null && events.some((e) => e.type === 'news')) firstAlertRound = round;
      assert.ok(g.news.length <= 1, `seed ${seed}: ${g.news.length} alerts live after round ${round}`);
      if (round < 7) assert.equal(g.news.length, 0, `seed ${seed}: alert before the round-7 draw`);
    }
    // The end-of-round-7 draw is forced, so the first alert opens round 8.
    assert.equal(firstAlertRound, 7, `seed ${seed}: first alert drawn at round ${firstAlertRound}`);
  }
});

test('roguelike difficulties: each ladder gates its own runs', () => {
  // Normal must alias the live ROGUE config — the balance-sim scripts tune
  // by mutating ROGUE.targets/bonuses and expect default games to see it.
  assert.equal(ROGUE_DIFFICULTIES.normal.targets, ROGUE.targets);
  assert.equal(ROGUE_DIFFICULTIES.normal.bonuses, ROGUE.bonuses);
  assert.equal(new Game({ mode: 'rogue', seed: 1 }).rogueCfg, ROGUE_DIFFICULTIES.normal);
  for (const [key, cfg] of Object.entries(ROGUE_DIFFICULTIES)) {
    const g = new Game({ mode: 'rogue', seed: 4, difficulty: key });
    g.chooseMascot(g.pendingChoice[0]);
    g.roll();
    g.roll();
    g.players[0].ep = cfg.targets[3] - 1;
    g.roll();
    assert.ok(g.over, `${key}: run should end below its R3 gate`);
    assert.deepEqual(g.failedCheckpoint, { round: 3, target: cfg.targets[3] });
  }
});

test('roguelike: three-mascot shop is 1 each plus 1 random repeat', () => {
  for (let seed = 0; seed < 15; seed++) {
    const g = new Game({ mode: 'rogue', seed });
    g.activeMascots = [1, 3, 4];
    g.pendingChoice = null;
    g.refreshTickets(0, { free: true });
    const counts = { 1: 0, 3: 0, 4: 0 };
    for (const id of g.players[0].tickets) counts[Math.floor(id / 100)] += 1;
    assert.equal(counts[1] + counts[3] + counts[4], 4);
    for (const c of Object.values(counts)) assert.ok(c >= 1 && c <= 2, `seed ${seed}: ${JSON.stringify(counts)}`);
  }
});

test('roguelike: stretch bonus pays 7 coins before interest', () => {
  const bonusSpec = ROGUE.bonuses[3];
  const setup = (ep) => {
    const g = new Game({ mode: 'rogue', seed: 12 });
    g.chooseMascot(g.pendingChoice[0]);
    g.roll();
    g.roll();
    g.players[0].ep = ep;
    g.players[0].coins = 10;
    return g;
  };
  // at the stretch target (inclusive): +7 lands before interest (floor(17/5)=3, not floor(10/5)=2)
  const g1 = setup(bonusSpec.over);
  const events = g1.roll();
  assert.ok(events.some((e) => e.type === 'bonus' && e.round === 3 && e.coins === bonusSpec.coins));
  assert.equal(g1.players[0].coins, 10 + 7 + CONFIG.coinsPerRound + Math.floor((10 + 7) / 5));
  // below the stretch target (but past the gate): no bonus
  const g2 = setup(bonusSpec.over - 1);
  const events2 = g2.roll();
  assert.ok(!events2.some((e) => e.type === 'bonus'));
  assert.equal(g2.players[0].coins, 10 + CONFIG.coinsPerRound + 2);
});

test('roguelike: benched mascots make no news; victory after round 15', () => {
  const g = new Game({ mode: 'rogue', seed: 8 });
  g.chooseMascot(g.pendingChoice[0]);
  g.round = 8; // rogue alerts are live from round 8
  for (let i = 0; i < 20; i++) {
    g.news = [];
    const rngValue = i / 20;
    g.rng = () => rngValue;
    g.drawNews([]);
    for (const a of g.news) assert.ok(g.isActive(a.mascotId), 'alert for a benched mascot');
  }

  const g2 = new Game({ mode: 'rogue', seed: 8 });
  g2.chooseMascot(g2.pendingChoice[0]);
  g2.activeMascots = MASCOTS.map((m) => m.id);
  g2.round = 14;
  g2.players[0].ep = ROGUE.targets[15] + 5;
  g2.roll();
  assert.ok(g2.over);
  assert.equal(g2.winner, true);
});

test('bots at every level play legal games to completion', () => {
  for (const level of Object.keys(BOT_LEVELS)) {
    for (let seed = 0; seed < 12; seed++) {
      const g = new Game({ mode: 2, seed });
      let rounds = 0;
      while (!g.over && rounds < 40) {
        botTakeTurn(g, level);
        g.roll();
        rounds += 1;
      }
      const bot = g.players[1];
      assert.ok(bot.coins >= 0, `${level} seed ${seed}: negative coins`);
      assert.ok(bot.ep >= 0, `${level} seed ${seed}: negative EP`);
    }
  }
});

test('no bot buys a ticket whose targets are all blocked by an alert', () => {
  for (const level of Object.keys(BOT_LEVELS)) {
    for (let seed = 0; seed < 20; seed++) {
      const g = new Game({ mode: 2, seed });
      g.news = [{ mascotId: 2, direction: -1, newsType: 'Earthquake', count: 1 }];
      g.flags[2] = FLAG.DOWN;
      const bot = g.players[1];
      bot.tickets = [101, 301, 401, 201]; // 201 = Bizarro "Up 1": dead while Bizarro is Down-only
      bot.coins = 50;
      botTakeTurn(g, level);
      assert.equal(bot.ticketSold[3], false, `${level} seed ${seed} bought a dead ticket`);
    }
  }
});

test('the hard bot outscores the easy bot on average', () => {
  const avgEP = (level) => {
    let total = 0;
    const games = 50;
    for (let seed = 0; seed < games; seed++) {
      const g = new Game({ mode: 2, seed });
      for (let r = 0; r < 10 && !g.over; r++) {
        botTakeTurn(g, level);
        if (!g.over) g.roll();
      }
      total += g.players[1].ep;
    }
    return total / games;
  };
  const easy = avgEP('easy');
  const hard = avgEP('hard');
  assert.ok(hard > easy, `hard avg ${hard} should beat easy avg ${easy}`);
});

test('simulated 1P games finish with sane scores', () => {
  // Smoke test: play 200 random games buying greedily, ensure no crashes and
  // plausible score ranges.
  let total = 0;
  for (let seed = 0; seed < 200; seed++) {
    const g = new Game({ mode: 1, seed });
    while (!g.over) {
      for (let slot = 0; slot < 4; slot++) g.buyTicket(0, slot);
      g.roll();
    }
    total += g.players[0].ep;
    assert.ok(g.players[0].ep >= 0);
  }
  const avg = total / 200;
  assert.ok(avg > 50 && avg < 2000, `average score ${avg} out of expected range`);
});

// --- Online play: hidden simultaneous rounds ---
function playOnline(seed, rounds) {
  // two "devices", each with its own Game; pseudo-random scripted players
  const dev = [0,1].map(() => new Game({ mode: 2, seed, splitShops: true }));
  let r = seed;
  const rnd = () => (r = (Math.imul(r, 1103515245) + 12345) >>> 0) / 2**32;
  let fizz = 0;
  for (let n = 0; n < rounds && !dev[0].over; n++) {
    const snaps = dev.map((g) => g.snapshotRound());
    assert.deepEqual(snaps[0].flags, snaps[1].flags);
    const acts = [[], []];
    for (const me of [0,1]) {
      const g = dev[me];
      for (let k = 0; k < 8; k++) {
        const x = rnd();
        if (x < 0.5) { const slot = Math.floor(rnd()*4); const res = g.buyTicket(me, slot); if (res.ok) acts[me].push({t:'buy', id: res.ticket.id}); }
        else if (x < 0.6) { if (g.refreshTickets(me).ok) acts[me].push({t:'refresh'}); }
        else { const slot = Math.floor(rnd()*2); const sp = spellById(g.players[me].spells[slot]); if (!sp) continue;
          const t = g.spellTargets(me, slot); const step = sp.needsTarget ? t[Math.floor(rnd()*t.length)] : null;
          const res = g.castSpell(me, slot, step ?? null); if (res.ok) acts[me].push({t:'spell', id: sp.id, step}); }
      }
    }
    dev.forEach((g, d) => {
      g.restoreRound(snaps[d]);
      for (const p of g.resolveOrder()) for (const a of acts[p]) { if (!g.applyAction(p, a).ok) fizz++; }
      // first resolver's replay must equal what they saw locally: checked below via checksum parity
      g.roll();
    });
    assert.equal(dev[0].checksum(), dev[1].checksum(), 'desync at round ' + n);
    assert.deepEqual(dev[0].players, dev[1].players);
  }
  return { fizz, ep: dev[0].players.map((p) => p.ep), round: dev[0].round };
}
test('online: two devices stay in lockstep through hidden rounds', () => {
  let total = 0;
  for (let seed = 1; seed <= 60; seed++) total += playOnline(seed, 60).round;
  assert.ok(total > 300);
});
test('online: first resolver replays exactly what they saw', () => {
  const g = new Game({ mode: 2, seed: 7, splitShops: true });
  const snap = g.snapshotRound();
  const res = g.buyTicket(0, 1);
  const local = JSON.stringify(g.players[0].board);
  g.restoreRound(snap);
  assert.equal(g.players[0].coins, CONFIG.startingCoins);
  g.applyAction(0, { t: 'buy', id: res.ticket.id });
  assert.equal(JSON.stringify(g.players[0].board), local);
});
test('online: a paid refresh on one device does not disturb the shared dice', () => {
  const a = new Game({ mode: 2, seed: 5, splitShops: true });
  const b = new Game({ mode: 2, seed: 5, splitShops: true });
  a.refreshTickets(0); a.refreshTickets(0);
  assert.deepEqual(a.roll().filter((e) => e.type === 'roll'), b.roll().filter((e) => e.type === 'roll'));
  assert.deepEqual(a.players[1].tickets, b.players[1].tickets);
});
test('online: spell on a vanished target fizzles without charging', () => {
  const g = new Game({ mode: 2, seed: 3, splitShops: true });
  g.players[0].ep = 100;
  const spell = SPELLS.find((s) => s.type === SPELL_TYPES.STEAL && g.isActive(s.mascotId));
  const res = g.applyAction(0, { t: 'spell', id: spell.id, step: 55 });
  assert.equal(res.ok, false);
  assert.equal(g.players[0].ep, 100);
});
