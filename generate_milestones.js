#!/usr/bin/env node
// Computes upcoming batting/bowling/fielding milestones and writes milestones.json
const { getAllMatchesAllSeries, apiGet, getCommentary } = require('./config');
const fs = require('fs');

// Fine-grained milestones (all view)
const RUN_MILESTONES      = [100,150,200,250,300,350,400,450,500,550,600,650,700,750,800,850,900,950,1000,1050,1100,1150,1200,1250,1300,1350,1400,1450,1500,1600,1700,1800,1900,2000];
const WKTS_MILESTONES     = [10,15,20,25,30,40,50,60,70,75,80,90,100];
const CATCH_MILESTONES    = [5,10,15,20,25,30,40,50];
const KEEPERCT_MILESTONES = [5,10,15,20,25,30,40,50];
const STUMPING_MILESTONES = [1,5,10,15,20];
const RUNOUT_MILESTONES   = [3,5,10,15,20];
const MOM_MILESTONES      = [1,5,10,15,20,25,30];
const FOURS_MILESTONES    = [25,50,75,100,125,150,200,250,300];
const SIXES_MILESTONES    = [10,20,30,40,50,75,100];

// Fastest milestone thresholds
const FAST_RUN      = [100,500,1000,1500,2000];
const FAST_WKTS     = [25,50,75,100,150,200,250];
const FAST_PTS      = [250,500,1000,1500,2000,2500,3000,3500,4000,4500];
const FAST_CATCH    = [10,20,30,50];
const FAST_STUMPING = [1,5,10,15,20];
const FAST_RUNOUT   = [5,10,15,20];
const FAST_FOURS    = [10,25,50,100,150,200];
const FAST_SIXES    = [10,25,50];
const FAST_MOM      = [1,5,10,15,20];

const RUN_BIG      = [250,500,750,1000,1250,1500,2000];
const WKTS_BIG     = [25,50,75,100];
const CATCH_BIG    = [10,20,30,50];
const KEEPERCT_BIG = [10,20,30,50];
const STUMPING_BIG = [1,5,10,20];
const FOURS_BIG    = [10,25,50,100,150,200,300];
const SIXES_BIG    = [10,25,50,100];
const MOM_BIG      = [1,5,10,15,20,25];
const RUNOUT_BIG   = [5,10,20];

// Windows for fine-grained
const RUN_WINDOW      = 50;
const WKT_WINDOW      = 5;
const CATCH_WINDOW    = 2;
const KEEPERCT_WINDOW = 2;
const STUMPING_WINDOW = 5;
const RUNOUT_WINDOW   = 2;
const FOURS_WINDOW    = 10;
const SIXES_WINDOW    = 5;
const MOM_WINDOW      = 1;

// Windows for big milestones
const RUN_BIG_WINDOW      = 100;
const WKTS_BIG_WINDOW     = 10;
const CATCH_BIG_WINDOW    = 5;
const KEEPERCT_BIG_WINDOW = 5;
const STUMPING_BIG_WINDOW = 5;
const RUNOUT_BIG_WINDOW   = 3;
const FOURS_BIG_WINDOW    = 20;
const SIXES_BIG_WINDOW    = 5;
const MOM_BIG_WINDOW      = 2;

const isJunk = name =>
  !name || name === 'null' || name.includes('Dummy') || name.includes('Guest') ||
  name.includes('Substitute') || name.includes('Sub)') || name.startsWith('&#');

function parseFielder(raw, howOut) {
  if (howOut === 'ct' || howOut === 'ctw') {
    // "c&b Kaushal K" — caught and bowled, bowler is the catcher
    if (/^c&b\s+/i.test(raw)) return raw.replace(/^c&b\s+/i, '').trim();
    // "c Srinath S b Akashdeep B" or "c &#8224;Yash M b Akashdeep B"
    const mx = raw.match(/^c\s+(.+?)\s+b\s+/i);
    return mx ? mx[1].replace(/&#\d+;/g, '').trim() : '';
  }
  if (howOut === 'st') {
    // "St Eshwar Chaitanya S b Gaurav M"
    const mx = raw.match(/^st\s+(.+?)\s+b\s+/i);
    return mx ? mx[1].trim() : '';
  }
  if (howOut === 'ro') {
    // "run out (Yash M)" or "run out (A/B)" — return first fielder only; use parseRunOutFielders for all
    const mx = raw.match(/run\s+out\s*\((.+?)\)/i);
    return mx ? mx[1].split('/')[0].trim() : '';
  }
}

function parseRunOutFielders(raw) {
  // Returns array of all credited fielders, e.g. ["Arpan D", "Hari V"] or ["Yash M"]
  const mx = raw.match(/run\s+out\s*\((.+?)\)/i);
  if (!mx) return [];
  return mx[1].split('/').map(s => s.trim()).filter(Boolean);
  return '';
}

(async () => {
  const matchesRaw = await getAllMatchesAllSeries();
  // Reverse to chronological order (oldest first) for fastest-milestone tracking
  const matches = [...matchesRaw].reverse();
  console.log('Total matches:', matches.length);

  // Extract public scorecard URL from match object
  function matchUrl(m) {
    const paper = m.links?.paperScoreCard || '';
    const id = paper.match(/matchId=(\d+)/)?.[1];
    return id ? 'https://cricclubs.com/Butcherscricketclub1/viewScorecard.do?matchId=' + id + '&clubId=1109751' : '';
  }
  const batters = {}, bowlers = {}, catches = {}, keeperCt = {}, stumpings = {}, runouts = {};
  const foursMap = {}, sixesMap = {}, momMap = {};
  const widesMap = {}, noBallsMap = {}, bowlerBalls = {}, dotBallsMap = {}, bowlerMatchCount = {};
  // Rivalries: keyed "batter|bowler"
  const dismissalsByPair = {}, sixesByPair = {}, foursByPair = {};
  const sixesOff = {}, foursOff = {}, commBalls = {};
  const captainStats = {}; // name -> { wins, losses, against: { opponentName -> {wins,losses} } }
  const playerWinPct = {}; // name -> { played, won }
  const biggestDefeats = []; // { date, winnerTeam, loserTeam, winnerCap, loserCap, margin, type }
  const fastest50s = []; // { name, runs, balls, fours, sixes, date }

  // Fastest milestone tracking: { playerName: { hits: { threshold: playerMatchCount } } }
  // playerMatchCount = number of matches the player personally appeared in (not global match number)
  const fastBat = {}, fastBowl = {}, fastFieldCt = {}, fastKeeperCt = {}, fastTotalCatch = {}, fastStumping = {}, fastRunOut = {}, fastFours = {}, fastSixes = {}, fastMom = {}, fastPts = {};
  // Per-player match appearance counters
  const playerMatchCount = {}, ptsMatchCount = {};

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const matchId = m.scoreSummary?.matchId || m.fixtureId;
    if (!matchId) continue;
    // Track which players appeared in this match so we increment their counter once
    const seenInMatch = new Set();
    try {
      const root = (await apiGet('series/match/' + matchId + '/scorecard')).data || {};

      // ── Captain win/loss tracking ────────────────────────────────────────────
      const mi = root.matchInfo || {};
      // Hardcoded captain overrides for matches missing captain data in CricClubs:
      // 2026-01-24 09:30 — Butchers-B (Abhishek Kumar Singh) vs Butchers-A (Praveen Karkhile)
      const CAPTAIN_OVERRIDES = {
        // fixtureId -> { team1Captain: id, team2Captain: id }
      };
      const override = CAPTAIN_OVERRIDES[m.fixtureId];
      if (override) { mi.team1Captain = override.team1Captain; mi.team2Captain = override.team2Captain; }
      if (!mi.team1Captain && m.date && m.date.startsWith('2026-01-24')) {
        mi.team1Captain = 'F-4-1aQaOKGP_80zheL7-w'; // Abhishek Kumar Singh (Butchers-B)
        mi.team2Captain = '_5Mc7iXkzNa9ihUc306PQw'; // Praveen Karkhile (Butchers-A)
      }
      const cap1Id = mi.team1Captain, cap2Id = mi.team2Captain;
      const winnerId = root.winner;
      if (cap1Id && cap2Id && winnerId && !root.isAbandoned) {
        // Resolve captain IDs to names via batting/bowling rows
        const idToName = {};
        for (const key of ['innings1','innings2','innings3','innings4']) {
          for (const p of [...(root[key]?.batting||[]), ...(root[key]?.bowling||[])]) {
            if (p.playerID && !idToName[p.playerID]) {
              idToName[p.playerID] = p.playerName?.trim() || ((p.firstName||'')+' '+(p.lastName||'')).trim();
            }
          }
        }
        const cap1Name = idToName[cap1Id];
        const cap2Name = idToName[cap2Id];
        const team1Id  = mi.teamOne;
        if (cap1Name && cap2Name) {
          if (!captainStats[cap1Name]) captainStats[cap1Name] = { wins: 0, losses: 0, against: {} };
          if (!captainStats[cap2Name]) captainStats[cap2Name] = { wins: 0, losses: 0, against: {} };
          if (!captainStats[cap1Name].against[cap2Name]) captainStats[cap1Name].against[cap2Name] = { wins: 0, losses: 0 };
          if (!captainStats[cap2Name].against[cap1Name]) captainStats[cap2Name].against[cap1Name] = { wins: 0, losses: 0 };
          const cap1Won = winnerId === team1Id;
          if (cap1Won) {
            captainStats[cap1Name].wins++;
            captainStats[cap1Name].against[cap2Name].wins++;
            captainStats[cap2Name].losses++;
            captainStats[cap2Name].against[cap1Name].losses++;
          } else {
            captainStats[cap1Name].losses++;
            captainStats[cap1Name].against[cap2Name].losses++;
            captainStats[cap2Name].wins++;
            captainStats[cap2Name].against[cap1Name].wins++;
          }

          // Biggest defeat margin
          const inn1 = root.innings1, inn2 = root.innings2;
          if (inn1 && inn2) {
            const date = (m.matchDateTime || '').slice(0, 10);
            const winnerTeam = cap1Won ? inn1.teamName : inn2.teamName;
            const loserTeam  = cap1Won ? inn2.teamName : inn1.teamName;
            const winnerCap  = cap1Won ? cap1Name : cap2Name;
            const loserCap   = cap1Won ? cap2Name : cap1Name;
            let margin, type;
            if (winnerId === inn1.teamId) {
              // defended — won by runs
              margin = (inn1.total || 0) - (inn2.total || 0);
              type = 'runs';
            } else {
              // chased — won by wickets
              margin = 10 - (inn2.wickets || 0);
              type = 'wickets';
            }
            if (margin > 0) biggestDefeats.push({ date, winnerTeam, loserTeam, winnerCap, loserCap, margin, type, url: matchUrl(m) });
          }
        }
      }

      // Resolve Player of the Match ID to a name via batting/bowling rows
      const momId = root.playerOfTheMatch;
      if (momId) {
        let momName = '';
        outer: for (const key of ['innings1','innings2','innings3','innings4']) {
          for (const b of (root[key]?.batting || [])) {
            if (b.playerID === momId && b.playerName) { momName = b.playerName.trim(); break outer; }
          }
          for (const b of (root[key]?.bowling || [])) {
            if (b.playerID === momId && (b.firstName || b.lastName)) {
              momName = ((b.firstName || '') + ' ' + (b.lastName || '')).trim(); break outer;
            }
          }
        }
        if (momName && !isJunk(momName)) {
          momMap[momName] = (momMap[momName] || 0) + 1;
          seenInMatch.add(momName);
          const momMatchNum = (playerMatchCount[momName] || 0) + 1;
          if (!fastMom[momName]) fastMom[momName] = { hits: {} };
          for (const t of FAST_MOM)
            if (!fastMom[momName].hits[t] && momMap[momName] >= t) fastMom[momName].hits[t] = momMatchNum;
          fastMom[momName].total = momMap[momName];
        }
      }

      for (const key of ['innings1', 'innings2', 'innings3', 'innings4']) {
        const inn = root[key];
        if (!inn) continue;
        for (const b of (inn.batting || [])) {
          const name = (b.playerName || '').trim();
          if (!name || name.includes('Guest') || name.includes('Dummy')) continue;
          const howOut = (b.howOut || '').toLowerCase();
          const outStr = (b.outStringNoLink || '').toLowerCase();
          if (howOut === 'ab') continue;
          if (outStr === 'dnb' || outStr === 'did not bat') continue;
          if ((parseInt(b.ballsFaced) || 0) === 0 && (parseInt(b.runsScored) || 0) === 0) continue;
          if (!batters[name]) batters[name] = 0;
          batters[name] += parseInt(b.runsScored) || 0;
          foursMap[name] = (foursMap[name] || 0) + (parseInt(b.fours) || 0);
          sixesMap[name] = (sixesMap[name] || 0) + (parseInt(b.sixers) || 0);
          seenInMatch.add(name);

          // Fastest batting — use this player's own match count
          if (!fastBat[name]) fastBat[name] = { hits: {} };
          const batMatchNum = (playerMatchCount[name] || 0) + 1; // +1 because seenInMatch not yet flushed
          for (const t of FAST_RUN) {
            if (!fastBat[name].hits[t] && batters[name] >= t) fastBat[name].hits[t] = batMatchNum;
          }
          fastBat[name].total = batters[name];
          if (!fastFours[name]) fastFours[name] = { hits: {} };
          for (const t of FAST_FOURS) {
            if (!fastFours[name].hits[t] && foursMap[name] >= t) fastFours[name].hits[t] = batMatchNum;
          }
          fastFours[name].total = foursMap[name];
          if (!fastSixes[name]) fastSixes[name] = { hits: {} };
          for (const t of FAST_SIXES) {
            if (!fastSixes[name].hits[t] && sixesMap[name] >= t) fastSixes[name].hits[t] = batMatchNum;
          }
          fastSixes[name].total = sixesMap[name];

          // Dismissals rivalry: extract bowler from outStringNoLink for all bowler-credited dismissals
          if (['b', 'ct', 'ctw', 'st', 'lbw', 'ht'].includes(howOut)) {
            const outRaw = b.outStringNoLink || '';
            let bowlerName = '';
            if (/^c&b\s+/i.test(outRaw)) {
              bowlerName = outRaw.replace(/^c&b\s+/i, '').trim();
            } else if (/^b\s+/i.test(outRaw)) {
              bowlerName = outRaw.replace(/^b\s+/i, '').trim();
            } else if (/^hit\s+wicket\s+/i.test(outRaw)) {
              bowlerName = outRaw.replace(/^hit\s+wicket\s+/i, '').trim();
            } else {
              const bm = outRaw.match(/\sb\s+([^(]+?)(?:\s*$)/i);
              bowlerName = bm ? bm[1].replace(/&#\d+;/g, '').trim() : '';
            }
            if (bowlerName && !isJunk(bowlerName) && !isJunk(name)) {
              const pair = name + '|' + bowlerName;
              dismissalsByPair[pair] = (dismissalsByPair[pair] || 0) + 1;
            }
          }

          if (['ct', 'ctw', 'st'].includes(howOut)) {
            const fielder = parseFielder(b.outStringNoLink || '', howOut);
            if (!isJunk(fielder)) {
              if (howOut === 'ct')  catches[fielder]   = (catches[fielder]   || 0) + 1;
              if (howOut === 'ctw') keeperCt[fielder]  = (keeperCt[fielder]  || 0) + 1;
              if (howOut === 'st')  stumpings[fielder] = (stumpings[fielder] || 0) + 1;
              seenInMatch.add(fielder);

              const fMatchNum = (playerMatchCount[fielder] || 0) + 1;
              if (howOut === 'ct') {
                if (!fastFieldCt[fielder]) fastFieldCt[fielder] = { hits: {} };
                for (const t of FAST_CATCH)
                  if (!fastFieldCt[fielder].hits[t] && catches[fielder] >= t) fastFieldCt[fielder].hits[t] = fMatchNum;
                fastFieldCt[fielder].total = catches[fielder];
              }
              if (howOut === 'ctw') {
                if (!fastKeeperCt[fielder]) fastKeeperCt[fielder] = { hits: {} };
                for (const t of FAST_CATCH)
                  if (!fastKeeperCt[fielder].hits[t] && keeperCt[fielder] >= t) fastKeeperCt[fielder].hits[t] = fMatchNum;
                fastKeeperCt[fielder].total = keeperCt[fielder];
              }
              if (howOut === 'ct' || howOut === 'ctw') {
                if (!fastTotalCatch[fielder]) fastTotalCatch[fielder] = { hits: {} };
                const total = (catches[fielder] || 0) + (keeperCt[fielder] || 0);
                for (const t of FAST_CATCH)
                  if (!fastTotalCatch[fielder].hits[t] && total >= t) fastTotalCatch[fielder].hits[t] = fMatchNum;
                fastTotalCatch[fielder].total = total;
              }
              if (howOut === 'st') {
                if (!fastStumping[fielder]) fastStumping[fielder] = { hits: {} };
                for (const t of FAST_STUMPING)
                  if (!fastStumping[fielder].hits[t] && stumpings[fielder] >= t) fastStumping[fielder].hits[t] = fMatchNum;
                fastStumping[fielder].total = stumpings[fielder];
              }
            }
          }
          if (howOut === 'ro') {
            // Credit every fielder listed, e.g. "run out (Arpan D/Hari V)" credits both
            const roFielders = parseRunOutFielders(b.outStringNoLink || '');
            for (const fielder of roFielders) {
              if (isJunk(fielder)) continue;
              runouts[fielder] = (runouts[fielder] || 0) + 1;
              seenInMatch.add(fielder);
              const fMatchNum = (playerMatchCount[fielder] || 0) + 1;
              if (!fastRunOut[fielder]) fastRunOut[fielder] = { hits: {} };
              for (const t of FAST_RUNOUT)
                if (!fastRunOut[fielder].hits[t] && runouts[fielder] >= t) fastRunOut[fielder].hits[t] = fMatchNum;
              fastRunOut[fielder].total = runouts[fielder];
            }
          }
        }
        for (const b of (inn.bowling || [])) {
          const name = ((b.firstName || '') + ' ' + (b.lastName || '')).trim();
          if (!name || name.includes('Guest') || name.includes('Dummy')) continue;
          if (!bowlers[name]) bowlers[name] = 0;
          bowlers[name] += parseInt(b.wickets) || 0;
          widesMap[name]   = (widesMap[name]   || 0) + (parseInt(b.wides)    || 0);
          noBallsMap[name] = (noBallsMap[name] || 0) + (parseInt(b.noBalls)  || 0);
          bowlerBalls[name]      = (bowlerBalls[name]      || 0) + (parseInt(b.balls)    || 0);
          dotBallsMap[name]      = (dotBallsMap[name]      || 0) + (parseInt(b.dotBalls) || 0);
          bowlerMatchCount[name] = (bowlerMatchCount[name] || 0) + 1;
          seenInMatch.add(name);

          // Fastest bowling — use this player's own match count
          if (!fastBowl[name]) fastBowl[name] = { hits: {} };
          const bowlMatchNum = (playerMatchCount[name] || 0) + 1;
          for (const t of FAST_WKTS) {
            if (!fastBowl[name].hits[t] && bowlers[name] >= t) fastBowl[name].hits[t] = bowlMatchNum;
          }
          fastBowl[name].total = bowlers[name];
        }
      }
      // After processing all innings, increment match count for every player who appeared
      for (const name of seenInMatch) playerMatchCount[name] = (playerMatchCount[name] || 0) + 1;

      // Player win %: track how often a player's team won
      if (!root.isAbandoned && root.winner) {
        const inningsWinnerTeam = {};
        for (const key of ['innings1','innings2','innings3','innings4']) {
          const inn = root[key];
          if (inn) inningsWinnerTeam[key] = inn.teamId === root.winner;
        }
        for (const key of ['innings1','innings2','innings3','innings4']) {
          const inn = root[key];
          if (!inn) continue;
          const teamWon = inningsWinnerTeam[key];
          for (const b of [...(inn.batting||[]), ...(inn.bowling||[])]) {
            const name = (b.playerName || ((b.firstName||'')+' '+(b.lastName||''))).trim();
            if (!name || isJunk(name)) continue;
            if (!playerWinPct[name]) playerWinPct[name] = { played: 0, won: 0 };
            if (!playerWinPct[name]._seenThisMatch) {
              playerWinPct[name].played++;
              if (teamWon) playerWinPct[name].won++;
              playerWinPct[name]._seenThisMatch = true;
            }
          }
        }
        for (const name of Object.keys(playerWinPct)) delete playerWinPct[name]._seenThisMatch;
      }
    } catch (e) {}
    if ((i + 1) % 20 === 0) process.stdout.write((i + 1) + '/' + matches.length + '\n');
  }

  // Convert a pair map ("batter|bowler" → count) to sorted top-N list
  const toTopPairs = (pairMap, n = 50) =>
    Object.entries(pairMap)
      .map(([pair, count]) => { const [batter, bowler] = pair.split('|'); return { batter, bowler, count }; })
      .sort((a, b) => b.count - a.count)
      .slice(0, n);

  const nearMilestone = (current, milestones, window) => {
    const next = milestones.find(ms => ms > current);
    if (!next) return null;
    const gap = next - current;
    return gap <= window ? { current, next, gap } : null;
  };

  const toList = (map, milestones, window) =>
    Object.entries(map)
      .map(([name, n]) => { const ms = nearMilestone(n, milestones, window); return ms ? { name, ...ms } : null; })
      .filter(Boolean).sort((a, b) => a.gap - b.gap);

  // Fastest: for each threshold, rank players by fewest matches to reach it
  const toFastest = (fastMap, thresholds) => {
    // Auto-extend: if any player has reached the last threshold, keep adding the next step
    const step = thresholds.length >= 2 ? thresholds[thresholds.length - 1] - thresholds[thresholds.length - 2] : thresholds[thresholds.length - 1];
    const maxTotal = Math.max(0, ...Object.values(fastMap).map(v => v.total || 0));
    const extended = [...thresholds];
    while (extended[extended.length - 1] <= maxTotal) {
      extended.push(extended[extended.length - 1] + step);
    }
    return extended.map(t => {
      const entries = Object.entries(fastMap)
        .filter(([, v]) => v.hits[t])
        .map(([name, v]) => ({ name, matches: v.hits[t] }))
        .sort((a, b) => a.matches - b.matches)
        .slice(0, 10);
      return { threshold: t, entries };
    }).filter(t => t.entries.length > 0);
  };


  // (i.e. smallest surplus above the last milestone crossed = crossed it most recently)
  const toAchieved = (map, milestones) =>
    Object.entries(map)
      .map(([name, n]) => {
        const crossed = [...milestones].reverse().find(ms => ms <= n);
        if (!crossed) return null;
        return { name, current: n, achieved: crossed, surplus: n - crossed };
      })
      .filter(Boolean)
      .sort((a, b) => b.current - a.current);

  const totalCatches = {};
  for (const [name, n] of Object.entries(catches))  totalCatches[name] = (totalCatches[name] || 0) + n;
  for (const [name, n] of Object.entries(keeperCt)) totalCatches[name] = (totalCatches[name] || 0) + n;

  // ── Top overs by runs ────────────────────────────────────────────────────────
  const allOvers = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const matchId = m.scoreSummary?.matchId || m.fixtureId;
    const date = (m.matchDateTime || '').slice(0, 10);
    const teams = (m.teamOne?.name || '') + ' vs ' + (m.teamTwo?.name || '');
    try {
      const commentary = await getCommentary(matchId);
      for (let inn = 1; inn <= 4; inn++) {
        const innData = commentary['innings' + inn + 'Balls'];
        if (!innData?.oversMap) continue;
        for (const [overKey, over] of Object.entries(innData.oversMap)) {
          const validBalls = (over.balls || []).filter(b => b.ballType !== 'Auto Comment Ball').sort((a, b) => (a.ball || 0) - (b.ball || 0));
          if (!validBalls.length) continue;
          let overRuns = 0;
          for (const ball of validBalls) {
            overRuns += (parseInt(ball.runs) || 0);
            // Rivalry: sixes and fours per batter-bowler pair
            const batter = ball.strikerName;
            const bowler = ball.bowlerName;
            if (batter && bowler && !isJunk(batter) && !isJunk(bowler)) {
              const pair = batter + '|' + bowler;
              if (ball.isSix) sixesByPair[pair]  = (sixesByPair[pair]  || 0) + 1;
              if (ball.isFour) foursByPair[pair] = (foursByPair[pair] || 0) + 1;
            }
            // Bowler totals for % calculation
            if (bowler && !isJunk(bowler)) {
              commBalls[bowler] = (commBalls[bowler] || 0) + 1;
              if (ball.isSix)  sixesOff[bowler]  = (sixesOff[bowler]  || 0) + 1;
              if (ball.isFour) foursOff[bowler] = (foursOff[bowler] || 0) + 1;
            }
          }
          const bowler = validBalls[0]?.bowlerName || 'Unknown';
          const batterContribs = {};
          for (const ball of validBalls) {
            const name = ball.strikerName;
            if (name) batterContribs[name] = (batterContribs[name] || 0) + (parseInt(ball.runs) || 0);
          }
          const batters = Object.entries(batterContribs)
            .sort((a, b) => b[1] - a[1])
            .map(([name, runs]) => ({ name, runs }));
          allOvers.push({ runs: overRuns, over: overKey, innings: inn, date, teams, bowler, batters });
        }
      }
    } catch (e) {}
  }
  allOvers.sort((a, b) => b.runs - a.runs || b.date.localeCompare(a.date));
  // Include all tied entries at the cutoff rank
  const topN = 3;
  const cutoff = allOvers[topN - 1]?.runs;
  const topOvers = allOvers.filter(o => o.runs >= cutoff);

  // ── Game Changers ─────────────────────────────────────────────────────────────
  const rescuers = {};   // batters who scored 25+ when team was 3 down under 40
  const defenders = {};  // bowlers who took 3+ wkts when their team scored under 90

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const matchId = m.scoreSummary?.matchId || m.fixtureId;
    if (!matchId) continue;
    try {
      const root = (await apiGet('series/match/' + matchId + '/scorecard')).data || {};
      if (!root.winner) continue;
      const date = (m.matchDateTime || '').slice(0, 10);

      for (const innKey of ['innings1', 'innings2', 'innings3', 'innings4']) {
        const inn = root[innKey];
        if (!inn || !inn.batting?.length) continue;
        const isWinnerInn = inn.teamId === root.winner;
        const isSecondInn = innKey === 'innings2' || innKey === 'innings4';

        // Rescuer: batter who scored 25+ at position 4+ when 3 wkts fell for < 40
        // Only applies to the chasing team (batting second)
        if (isSecondInn) {
          let wickets = 0, runsWhen3rdFell = null;
          for (const b of inn.batting) {
            const ho = (b.howOut || '').toLowerCase();
            const os = (b.outStringNoLink || '').toLowerCase();
            if (ho && !['ab','rtno','rt','rto',''].includes(ho) && os !== 'dnb' && os !== 'not out' && os !== 'did not bat') {
              wickets++;
              if (wickets === 3) {
                runsWhen3rdFell = inn.batting.slice(0, inn.batting.indexOf(b) + 1).reduce((s, x) => s + (parseInt(x.runsScored) || 0), 0);
              }
            }
          }
          if (runsWhen3rdFell !== null && runsWhen3rdFell <= 40) {
            let pos = 0;
            for (const b of inn.batting) {
              pos++;
              if (pos < 4) continue;
              const runs = parseInt(b.runsScored) || 0;
              const name = (b.playerName || '').trim();
              if (runs < 25 || isJunk(name)) continue;
              if (!rescuers[name]) rescuers[name] = { count: 0, wins: 0, instances: [] };
              rescuers[name].count++;
              if (isWinnerInn) rescuers[name].wins++;
              rescuers[name].instances.push({ runs, runsWhen3rdFell, won: isWinnerInn, date, url: matchUrl(m) });
            }
          }
        }

        // Defender: bowler who took 3+ wkts when winning team scored under 90
        // Only applies when the bowling side is bowling second (defending their total)
        if (!isSecondInn) {
          const bowlingInnKey = { innings1:'innings2', innings3:'innings4' }[innKey];
          const bowlInn = root[bowlingInnKey];
          if (!bowlInn || bowlInn.teamId !== root.winner) continue;
          const teamTotal = inn.total || 0;
          if (teamTotal > 90) continue;
          for (const b of (bowlInn.bowling || [])) {
            const name = ((b.firstName || '') + ' ' + (b.lastName || '')).trim();
            if (isJunk(name)) continue;
            const wkts = parseInt(b.wickets) || 0;
            if (wkts < 3) continue;
            if (!defenders[name]) defenders[name] = { count: 0, instances: [] };
            defenders[name].count++;
            defenders[name].instances.push({ wkts, teamTotal, date, url: matchUrl(m) });
          }
        }
      }
    } catch (e) {}
  }

  const toGameChangers = (map) =>
    Object.entries(map)
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.count - a.count);

  // ── Fastest 50s (ball-by-ball) ────────────────────────────────────────────────
  for (const m of matches) {
    const matchId = m.scoreSummary?.matchId || m.fixtureId;
    const date = (m.matchDateTime || '').slice(0, 10);
    if (!matchId) continue;
    try {
      const commentary = await getCommentary(matchId);
      for (const innKey of ['innings1Balls', 'innings2Balls', 'innings3Balls', 'innings4Balls']) {
        const innBalls = commentary[innKey];
        if (!innBalls?.oversMap) continue;
        const batterRuns = {}, batterBalls = {};
        for (const [, over] of Object.entries(innBalls.oversMap)) {
          const validBalls = (over.balls || []).filter(b => b.ballType !== 'Auto Comment Ball').sort((a, b) => (a.ball||0) - (b.ball||0));
          for (const ball of validBalls) {
            const batter = ball.strikerName;
            if (!batter || isJunk(batter)) continue;
            const runs = parseInt(ball.runs) || 0;
            const isExtra = ball.ballType === 'Wide' || ball.ballType === 'No Ball';
            batterRuns[batter] = (batterRuns[batter] || 0) + runs;
            if (!isExtra) batterBalls[batter] = (batterBalls[batter] || 0) + 1;
            // Record the ball count at which batter crossed 50
            if (batterRuns[batter] >= 50 && (batterRuns[batter] - runs) < 50) {
              fastest50s.push({ name: batter, balls: batterBalls[batter], runs: batterRuns[batter], date, url: matchUrl(m) });
            }
          }
        }
      }
    } catch (_) {}
  }

  // ── Defended low RR / Chased high RR ─────────────────────────────────────────
  // defendedLowRR: batting team set a total, required rate for chaser was ≤6, batting team won
  // chasedHighRR:  chasing team won against a required rate of ≥6
  const defendedLowRR = [];  // { date, time, team, total, overs, reqRate, topPerformer }
  const chasedHighRR  = [];  // { date, time, team, target, overs, reqRate, topPerformer }

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const matchId = m.scoreSummary?.matchId || m.fixtureId;
    if (!matchId) continue;
    try {
      const root = (await apiGet('series/match/' + matchId + '/scorecard')).data || {};
      if (!root.winner || root.isAbandoned) continue;
      const totalOvers = root.matchInfo?.overs || 14;
      const dateTime = m.matchDateTime || '';
      const date = dateTime.slice(0, 10);
      const time = dateTime.slice(11, 16);

      const inn1 = root.innings1, inn2 = root.innings2;
      if (!inn1 || !inn2) continue;

      const target = (inn1.total || 0) + 1;
      const reqRate = target / totalOvers;

      if (reqRate <= 6 && inn1.teamId === root.winner) {
        // Defended: inn1 team set total, inn2 team needed ≤6 RR but lost
        // Top performer from defending team = best bowler in inn2 (defending team bowled in inn2)
        const bowlers = (inn2.bowling || [])
          .map(b => ({ name: ((b.firstName||'')+' '+(b.lastName||'')).trim(), wkts: b.wickets||0, runs: b.runs||0 }))
          .filter(b => !isJunk(b.name))
          .sort((a, b) => b.wkts - a.wkts || a.runs - b.runs);
        const topPerformer = bowlers[0] ? `${bowlers[0].name} (${bowlers[0].wkts}w/${bowlers[0].runs}r)` : '';
        defendedLowRR.push({ date, time, team: inn1.teamName, total: inn1.total, overs: totalOvers, reqRate: Math.round(reqRate * 100) / 100, topPerformer, url: matchUrl(m) });
      }

      if (reqRate >= 6 && inn2.teamId === root.winner) {
        // Chased: inn2 team won chasing a target that needed ≥6 RR
        // Top performer from chasing team = top scorer in inn2
        const batters = (inn2.batting || [])
          .map(b => ({ name: (b.playerName||'').trim(), runs: parseInt(b.runsScored)||0, balls: parseInt(b.ballsFaced)||0 }))
          .filter(b => !isJunk(b.name))
          .sort((a, b) => b.runs - a.runs || a.balls - b.balls); // tie-break: fewer balls = better SR
        const top = batters[0];
        const topPerformer = top ? `${top.name} (${top.runs}r${top.balls ? '/'+top.balls+'b' : ''})` : '';
        chasedHighRR.push({ date, time, team: inn2.teamName, target, overs: totalOvers, reqRate: Math.round(reqRate * 100) / 100, topPerformer, url: matchUrl(m) });
      }
    } catch (e) {}
  }

  // Sort by date descending (most recent first)
  defendedLowRR.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  chasedHighRR.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  function winProb(runsScored, target, oversPlayed, totalOvers, wickets) {
    const oversLeft = totalOvers - oversPlayed;
    if (oversLeft <= 0) return runsScored >= target ? 1 : 0;
    if (wickets >= 10) return 0;
    const needed = target - runsScored;
    const rrr = needed / oversLeft;
    const crrAtStart = target / totalOvers;
    const wicketPenalty = wickets * 0.04;
    const rrrPressure = (rrr - crrAtStart) / crrAtStart;
    const prob = 1 / (1 + Math.exp(2.5 * (rrrPressure + wicketPenalty)));
    return Math.max(0.02, Math.min(0.98, prob));
  }

  const wpaMap = {};     // name -> { wpa, matchIds }
  const rescueMap = {};  // name -> { count, totalRescueWpa, instances[] }

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const matchId = m.scoreSummary?.matchId || m.fixtureId;
    if (!matchId) continue;
    try {
      const root = (await apiGet('series/match/' + matchId + '/scorecard')).data || {};
      if (!root.winner || !root.innings1 || !root.innings2) continue;
      const totalOvers = parseInt(root.matchInfo?.overs || 14);
      const commentary = await getCommentary(matchId);

      // Process both innings: innings1 = first batting, innings2 = chase
      for (const innNum of [1, 2]) {
        const innKey = 'innings' + innNum;
        const inn = root[innKey];
        const innBalls = commentary[innKey + 'Balls'];
        if (!inn || !innBalls?.oversMap) continue;

        const isChase = innNum === 2;
        const target = isChase ? (root.innings1.total || 0) + 1 : (inn.total || 0) + 1;
        const battingTeamWon = inn.teamId === root.winner;

        // Collect all balls in order for rescue detection
        const allBalls = [];
        let cumRuns = 0, cumWkts = 0;
        for (const [overKey, over] of Object.entries(innBalls.oversMap)) {
          const overNum = parseInt(overKey.replace('Over', ''));
          const validBalls = (over.balls || []).filter(b => b.ballType !== 'Auto Comment Ball').sort((a, b) => (a.ball || 0) - (b.ball || 0));
          let legalBallCount = 0; // only Good Ball advances the over fraction
          for (let bi = 0; bi < validBalls.length; bi++) {
            const ball = validBalls[bi];
            const isExtras = ball.ballType === 'Wide' || ball.ballType === 'No Ball';
            const ballRuns = parseInt(ball.runs) || 0;
            const isWkt = ball.outMethod && ball.outMethod !== 'Not Out';
            const wpBefore = winProb(cumRuns, target, Math.min(overNum + legalBallCount / 6, totalOvers - 0.01), totalOvers, cumWkts);
            cumRuns += ballRuns;
            if (isWkt) cumWkts++;
            if (!isExtras) legalBallCount++;
            const wpAfter = winProb(cumRuns, target, Math.min(overNum + legalBallCount / 6, totalOvers - 0.01), totalOvers, cumWkts);
            allBalls.push({ ball, overNum, legalBallCount, wpBefore, wpAfter, ballRuns, isWkt, bowlerName: validBalls[0]?.bowlerName || '' });
          }
        }

        // WPA accumulation (unchanged logic)
        for (const entry of allBalls) {
          const { ball, wpBefore, wpAfter, bowlerName } = entry;
          const swing = wpAfter - wpBefore;
          const batter = ball.strikerName;
          if (batter && !isJunk(batter)) {
            const batterWpa = battingTeamWon ? swing : -swing;
            if (!wpaMap[batter]) wpaMap[batter] = { wpa: 0, matchIds: new Set() };
            wpaMap[batter].wpa += batterWpa;
            wpaMap[batter].matchIds.add(matchId);
          }
        }
        // Over-level WPA for bowlers
        cumRuns = 0; cumWkts = 0;
        for (const [overKey, over] of Object.entries(innBalls.oversMap)) {
          const overNum = parseInt(overKey.replace('Over', ''));
          const validBalls = (over.balls || []).filter(b => b.ballType !== 'Auto Comment Ball').sort((a, b) => (a.ball || 0) - (b.ball || 0));
          if (!validBalls.length) continue;
          const bowlerName = validBalls[0]?.bowlerName || '';
          const wpOverStart = winProb(cumRuns, target, overNum, totalOvers, cumWkts);
          for (const b of validBalls) { cumRuns += parseInt(b.runs) || 0; if (b.outMethod && b.outMethod !== 'Not Out') cumWkts++; }
          const wpOverEnd = winProb(cumRuns, target, overNum + 1, totalOvers, cumWkts);
          const overSwing = wpOverEnd - wpOverStart;
          if (bowlerName && !isJunk(bowlerName)) {
            const bowlerWpa = battingTeamWon ? -overSwing : overSwing;
            if (!wpaMap[bowlerName]) wpaMap[bowlerName] = { wpa: 0, matchIds: new Set() };
            wpaMap[bowlerName].wpa += bowlerWpa;
            wpaMap[bowlerName].matchIds.add(matchId);
          }
        }

        // ── Rescue detection ──────────────────────────────────────────────────
        // Batting rescue (chasing): batting team win% dropped below 50%, team won — credit top batter
        // Bowling rescue (defending): fielding team's win% (= 1 - batting wp) dropped below 50%
        //   i.e. batting team wp rose above 50% at some point, but fielding team still won — credit top bowler
        const date = (m.matchDateTime || '').slice(0, 10);

        if (battingTeamWon && isChase) {
          // Chasing rescue: only innings 2 — we have a real target to measure against
          const lowestWp = Math.min(...allBalls.map(e => e.wpBefore));
          if (lowestWp < 0.40) {
            const lowestIdx = allBalls.findIndex(e => e.wpBefore === lowestWp);
            // Capture match state at lowest point for explanation
            const lowestBall = allBalls[lowestIdx];
            let runsAtLow = 0, wktsAtLow = 0;
            for (let i = 0; i < lowestIdx; i++) { runsAtLow += allBalls[i].ballRuns; if (allBalls[i].isWkt) wktsAtLow++; }
            const overAtLow = lowestBall.overNum + (lowestBall.legalBallCount / 6);
            const neededAtLow = target - runsAtLow;
            const oversLeftAtLow = Math.max(0.1, totalOvers - overAtLow);

            const rescueWpaByBatter = {};
            const batterRuns = {};
            let teamRunsFromLow = 0;
            for (let ri = lowestIdx; ri < allBalls.length; ri++) {
              const { ball, wpBefore, wpAfter } = allBalls[ri];
              const swing = wpAfter - wpBefore;
              const batter = ball.strikerName;
              const ballR = allBalls[ri].ballRuns || 0;
              teamRunsFromLow += ballR;
              if (batter && !isJunk(batter)) {
                if (swing > 0) rescueWpaByBatter[batter] = (rescueWpaByBatter[batter] || 0) + swing;
                batterRuns[batter] = (batterRuns[batter] || 0) + ballR;
              }
            }
            const entries = Object.entries(rescueWpaByBatter).sort((a, b) => b[1] - a[1]);
            if (entries.length) {
              const [topRescuer, rescueWpa] = entries[0];
              if (rescueWpa < 0.25) continue;              if (!rescueMap[topRescuer]) rescueMap[topRescuer] = { count: 0, totalRescueWpa: 0, instances: [] };
              rescueMap[topRescuer].count++;
              rescueMap[topRescuer].totalRescueWpa += rescueWpa;
              const myRuns = batterRuns[topRescuer] || 0;
              const contribStr = myRuns === teamRunsFromLow
                ? myRuns + ' runs from that point'
                : myRuns + ' runs from that point (team scored ' + teamRunsFromLow + ')';
              rescueMap[topRescuer].instances.push({
                type: 'bat',
                lowestWp: Math.round(lowestWp * 1000) / 10,
                rescueWpa: Math.round(rescueWpa * 100) / 100,
                date, matchId, url: matchUrl(m),
                needed: neededAtLow,
                oversLeft: Math.round(oversLeftAtLow * 10) / 10,
                wickets: wktsAtLow,
                target,
                contributed: contribStr,
              });
            }
          }
        } else if (isChase) {
          // Defending rescue: only applies to innings 2 (chase) where chasing team lost = defending team won
          const highestBattingWp = Math.max(...allBalls.map(e => e.wpBefore));
          if (highestBattingWp > 0.60) { // defending rescue: chasing team wp rose above 60% (= defending team below 40%)
            const peakIdx = allBalls.findIndex(e => e.wpBefore === highestBattingWp);
            const peakBall = allBalls[peakIdx];
            let runsAtPeak = 0, wktsAtPeak = 0;
            for (let i = 0; i < peakIdx; i++) { runsAtPeak += allBalls[i].ballRuns; if (allBalls[i].isWkt) wktsAtPeak++; }
            const overAtPeak = peakBall.overNum + (peakBall.legalBallCount / 6);
            const neededAtPeak = target - runsAtPeak;
            const oversLeftAtPeak = Math.max(0.1, totalOvers - overAtPeak);

            const rescueWpaByBowler = {};
            const bowlerWkts = {}, bowlerRunsConceded = {};
            for (let ri = peakIdx; ri < allBalls.length; ri++) {
              const { bowlerName, wpBefore, wpAfter, ballRuns, isWkt } = allBalls[ri];
              const swing = wpBefore - wpAfter;
              if (bowlerName && !isJunk(bowlerName)) {
                if (swing > 0) rescueWpaByBowler[bowlerName] = (rescueWpaByBowler[bowlerName] || 0) + swing;
                bowlerRunsConceded[bowlerName] = (bowlerRunsConceded[bowlerName] || 0) + (ballRuns || 0);
                if (isWkt) bowlerWkts[bowlerName] = (bowlerWkts[bowlerName] || 0) + 1;
              }
            }
            const entries = Object.entries(rescueWpaByBowler).sort((a, b) => b[1] - a[1]);
            if (entries.length) {
              const [topRescuer, rescueWpa] = entries[0];
              if (rescueWpa < 0.25) continue;              if (!rescueMap[topRescuer]) rescueMap[topRescuer] = { count: 0, totalRescueWpa: 0, instances: [] };
              rescueMap[topRescuer].count++;
              rescueMap[topRescuer].totalRescueWpa += rescueWpa;
              const wkts = bowlerWkts[topRescuer] || 0;
              const runs = bowlerRunsConceded[topRescuer] || 0;
              rescueMap[topRescuer].instances.push({
                type: 'bowl',
                lowestWp: Math.round((1 - highestBattingWp) * 1000) / 10,
                rescueWpa: Math.round(rescueWpa * 100) / 100,
                date, matchId, url: matchUrl(m),
                needed: neededAtPeak,
                oversLeft: Math.round(oversLeftAtPeak * 10) / 10,
                wickets: wktsAtPeak,
                target,
                contributed: wkts + ' wkt' + (wkts !== 1 ? 's' : '') + ' / ' + runs + ' runs from that point',
              });
            }
          }
        }
      }
    } catch (e) {}
  }

  const matchRescuers = Object.entries(rescueMap)
    .map(([name, v]) => ({
      name,
      count: v.count,
      totalRescueWpa: Math.round(v.totalRescueWpa * 100) / 100,
      instances: v.instances.sort((a, b) => a.lowestWp - b.lowestWp),
    }))
    .filter(r => r.count >= 1)
    .sort((a, b) => b.count - a.count || b.totalRescueWpa - a.totalRescueWpa);

  const wpa = Object.entries(wpaMap)
    .map(([name, v]) => ({ name, wpa: Math.round(v.wpa * 100) / 100, matches: v.matchIds.size }))
    .filter(r => r.matches >= 5)
    .sort((a, b) => b.wpa - a.wpa);

  // ── Ranking history: who held #1 after each match ───────────────────────────
  // Uses the official CricClubs points formula computed from scorecard data.
  // Fielding points (catches/stumpings/run-outs) are included via existing maps.
  // All non-practice matches included (BPL + W3-June + W4-June).

  function calcBattingPts(runs, balls, fours, sixes, isOut) {
    let pts = runs + fours + sixes * 2;
    if (isOut && runs === 0) pts -= 2;
    if (runs >= 10)  pts += 1;
    if (runs >= 20)  pts += 2;
    if (runs >= 30)  pts += 4;
    if (runs >= 40)  pts += 6;
    if (runs >= 50)  pts += 8;
    if (runs >= 50)  pts += 8;  // half-century bonus
    if (runs >= 100) pts += 20;
    return pts;
  }
  function calcBowlingPts(runs, balls, wickets, maidens) {
    if (balls === 0) return 0;
    let pts = wickets * 20 + maidens * 15;
    if (wickets >= 5)      pts += 12;
    else if (wickets >= 4) pts += 8;
    else if (wickets >= 3) pts += 5;
    else if (wickets >= 2) pts += 3;
    if (balls >= 12) {
      const econ = runs / (balls / 6);
      if (econ < 2)        pts += 10;
      else if (econ < 4)   pts += 7;
      else if (econ < 6)   pts += 5;
      else if (econ < 8)   pts += 2;
      else if (econ < 10)  pts -= 1;
      else if (econ < 12)  pts -= 3;
      else                 pts -= 5;
    }
    return pts;
  }

  const rankingMatchesAt1 = {}; // name -> total match count at #1
  const rankingLongest = {};    // name -> longest consecutive streak
  const rankingTimeline = [];   // { date, name } — only on transitions
  const batMatchesAt1 = {}, batLongest = {}, batTimeline = [];
  const bowlMatchesAt1 = {}, bowlLongest = {}, bowlTimeline = [];
  const fieldMatchesAt1 = {}, fieldLongest = {}, fieldTimeline = [];
  const topMatchPerformances = []; // { date, time, name, pts, breakdown }
  // streak state
  let curRank = null, curRankLen = 0;
  let curBat = null, curBatLen = 0;
  let curBowl = null, curBowlLen = 0;
  let curField = null, curFieldLen = 0;
  function trackStreak(name, cur, curLen, longestMap) {
    if (name === cur) { curLen++; }
    else { if (cur) longestMap[cur] = Math.max(longestMap[cur]||0, curLen); cur = name; curLen = 1; }
    return [cur, curLen];
  }
  {
    const cumPts = {}, cumBat = {}, cumBowl = {}, cumField = {};
    const chronological = [...matchesRaw]
      .sort((a, b) => (a.matchDateTime||'').localeCompare(b.matchDateTime||''));
    for (const m of chronological) {
      const matchId = m.scoreSummary?.matchId || m.fixtureId;
      const date = (m.matchDateTime || '').slice(0, 10);
      const time = (m.matchDateTime || '').slice(11, 16);
      if (!matchId) continue;
      const seenInMatch2 = new Set();
      try {
        const root = (await apiGet('series/match/' + matchId + '/scorecard')).data || {};

        // Per-match points tracker
        const matchPts = {}, matchBat = {}, matchBowl = {}, matchField = {};
        const addM = (obj, name, v) => { if (!isJunk(name)) { obj[name] = (obj[name]||0) + v; seenInMatch2.add(name); } };

        // Build playerID -> name map for this match
        const idToName = {};
        for (const key of ['innings1','innings2','innings3','innings4']) {
          for (const p of [...(root[key]?.batting||[]), ...(root[key]?.bowling||[])]) {
            if (p.playerID && !idToName[p.playerID]) {
              idToName[p.playerID] = (p.playerName || ((p.firstName||'') + ' ' + (p.lastName||''))).trim();
            }
          }
        }

        for (const key of ['innings1','innings2','innings3','innings4']) {
          const inn = root[key];
          if (!inn) continue;
          for (const b of (inn.batting || [])) {
            const name = (b.playerName || ((b.firstName||'') + ' ' + (b.lastName||''))).trim();
            if (!name) continue;
            const how = b.howOut;
            // Skip Retired Hurt — CricClubs excludes these from batting points
            if (how !== 'rt') {
              const bp = calcBattingPts(b.runsScored||0, b.ballsFaced||0, b.fours||0, b.sixers||0, b.isOut==='1'||b.isOut===1);
              cumPts[name] = (cumPts[name] || 0) + bp;
              cumBat[name] = (cumBat[name] || 0) + bp;
              addM(matchPts, name, bp); addM(matchBat, name, bp);
            }
            if (how === 'ct') {
              const fielder = idToName[b.wicketTaker2] || (b.howOut === 'ct' && /^c&b/i.test(b.outStringNoLink||'') ? idToName[b.wicketTaker1] : '');
              if (fielder) { cumPts[fielder] = (cumPts[fielder]||0) + 8; cumField[fielder] = (cumField[fielder]||0) + 8; addM(matchPts, fielder, 8); addM(matchField, fielder, 8); }
            } else if (how === 'ctw') {
              const keeper = idToName[b.wicketTaker2];
              if (keeper) { cumPts[keeper] = (cumPts[keeper]||0) + 8; cumField[keeper] = (cumField[keeper]||0) + 8; addM(matchPts, keeper, 8); addM(matchField, keeper, 8); }
            } else if (how === 'st') {
              const keeper = idToName[b.wicketTaker2];
              if (keeper) { cumPts[keeper] = (cumPts[keeper]||0) + 12; cumField[keeper] = (cumField[keeper]||0) + 12; addM(matchPts, keeper, 12); addM(matchField, keeper, 12); }
            } else if (how === 'ro') {
              const direct = idToName[b.wicketTaker1];
              const indirect = idToName[b.wicketTaker2];
              if (direct)   { cumPts[direct]   = (cumPts[direct]  ||0) + 12; cumField[direct]   = (cumField[direct]  ||0) + 12; addM(matchPts, direct, 12); addM(matchField, direct, 12); }
              if (indirect && indirect !== direct) { cumPts[indirect] = (cumPts[indirect]||0) + 6; cumField[indirect] = (cumField[indirect]||0) + 6; addM(matchPts, indirect, 6); addM(matchField, indirect, 6); }
            }
          }
          for (const b of (inn.bowling || [])) {
            const name = (b.playerName || ((b.firstName||'') + ' ' + (b.lastName||''))).trim();
            if (!name) continue;
            const bp = calcBowlingPts(b.runs||0, b.balls||0, b.wickets||0, b.maidens||0);
            cumPts[name] = (cumPts[name] || 0) + bp;
            cumBowl[name] = (cumBowl[name] || 0) + bp;
            addM(matchPts, name, bp); addM(matchBowl, name, bp);
          }
        }

        // MOM: 25pts — goes into overall only, not fielding
        // playerOfTheMatch may be a player ID or a name depending on API response
        const momRaw = (root.playerOfTheMatch || '').trim();
        const mom = idToName[momRaw] || momRaw;
        if (mom) { cumPts[mom] = (cumPts[mom]||0) + 25; addM(matchPts, mom, 25); }

        // 3-catch bonus: 4pts per 3 catches in a single match
        // wt1=bowler, wt2=fielder for ct/ctw — use wt2
        const catchCount = {};
        for (const key of ['innings1','innings2','innings3','innings4']) {
          for (const b of (root[key]?.batting || [])) {
            const isCAB = /^c&b/i.test(b.outStringNoLink||'');
            if (b.howOut === 'ct') {
              const fielder = isCAB ? idToName[b.wicketTaker1] : idToName[b.wicketTaker2];
              if (fielder) catchCount[fielder] = (catchCount[fielder] || 0) + 1;
            } else if (b.howOut === 'ctw') {
              const keeper = idToName[b.wicketTaker2];
              if (keeper) catchCount[keeper] = (catchCount[keeper] || 0) + 1;
            }
          }
        }
        for (const [fielder, cnt] of Object.entries(catchCount)) {
          if (cnt >= 3) { cumPts[fielder] = (cumPts[fielder]||0) + 4; cumField[fielder] = (cumField[fielder]||0) + 4; addM(matchPts, fielder, 4); addM(matchField, fielder, 4); }
        }

        // Record top performer for this match
        const topMatch = Object.entries(matchPts).filter(([n]) => !isJunk(n)).sort((a, b) => b[1] - a[1])[0];
        if (topMatch) {
          const [topName, topPts] = topMatch;
          topMatchPerformances.push({
            date, time, name: topName, pts: topPts,
            bat: matchBat[topName] || 0,
            bowl: matchBowl[topName] || 0,
            field: matchField[topName] || 0,
            mom: (mom === topName) ? 25 : 0,
            url: matchUrl(m),
          });
        }
      } catch (_) {}

      // Increment per-player match count for pts tracking, then check thresholds
      for (const name of seenInMatch2) ptsMatchCount[name] = (ptsMatchCount[name] || 0) + 1;
      // Track fastest points milestones using per-player match count from first loop
      for (const [name, p] of Object.entries(cumPts)) {
        if (isJunk(name)) continue;
        const mCount = ptsMatchCount[name] || 0;
        if (!fastPts[name]) fastPts[name] = { hits: {} };
        for (const t of FAST_PTS) {
          if (!fastPts[name].hits[t] && p >= t) fastPts[name].hits[t] = mCount;
        }
        fastPts[name].total = p;
      }

      const top = Object.entries(cumPts).sort((a, b) => b[1] - a[1])[0];
      if (!top) continue;
      rankingMatchesAt1[top[0]] = (rankingMatchesAt1[top[0]] || 0) + 1;
      [curRank, curRankLen] = trackStreak(top[0], curRank, curRankLen, rankingLongest);
      const prev = rankingTimeline[rankingTimeline.length - 1];
      if (!prev || prev.name !== top[0]) rankingTimeline.push({ date, name: top[0] });

      const topBat = Object.entries(cumBat).sort((a, b) => b[1] - a[1])[0];
      if (topBat) { batMatchesAt1[topBat[0]] = (batMatchesAt1[topBat[0]]||0) + 1; [curBat, curBatLen] = trackStreak(topBat[0], curBat, curBatLen, batLongest); const pb = batTimeline[batTimeline.length-1]; if (!pb || pb.name !== topBat[0]) batTimeline.push({ date, name: topBat[0] }); }

      const topBowl = Object.entries(cumBowl).sort((a, b) => b[1] - a[1])[0];
      if (topBowl) { bowlMatchesAt1[topBowl[0]] = (bowlMatchesAt1[topBowl[0]]||0) + 1; [curBowl, curBowlLen] = trackStreak(topBowl[0], curBowl, curBowlLen, bowlLongest); const pb = bowlTimeline[bowlTimeline.length-1]; if (!pb || pb.name !== topBowl[0]) bowlTimeline.push({ date, name: topBowl[0] }); }

      const topField = Object.entries(cumField).sort((a, b) => b[1] - a[1])[0];
      if (topField) { fieldMatchesAt1[topField[0]] = (fieldMatchesAt1[topField[0]]||0) + 1; [curField, curFieldLen] = trackStreak(topField[0], curField, curFieldLen, fieldLongest); const pb = fieldTimeline[fieldTimeline.length-1]; if (!pb || pb.name !== topField[0]) fieldTimeline.push({ date, name: topField[0] }); }
    }
    // Flush final streaks
    if (curRank)  rankingLongest[curRank]  = Math.max(rankingLongest[curRank]  || 0, curRankLen);
    if (curBat)   batLongest[curBat]       = Math.max(batLongest[curBat]       || 0, curBatLen);
    if (curBowl)  bowlLongest[curBowl]     = Math.max(bowlLongest[curBowl]     || 0, curBowlLen);
    if (curField) fieldLongest[curField]   = Math.max(fieldLongest[curField]   || 0, curFieldLen);
  }

  function toRankHistory(longestMap, totalMap) {
    const names = new Set([...Object.keys(longestMap), ...Object.keys(totalMap)]);
    return [...names]
      .map(name => ({ name, matchCount: longestMap[name] || 1, total: totalMap[name] || 1 }))
      .sort((a, b) => b.matchCount - a.matchCount);
  }

  const rankingHistory = toRankHistory(rankingLongest, rankingMatchesAt1);

  const output = {
    updatedAt: new Date().toISOString(),
    batting:      { big: toList(batters,      RUN_BIG,       RUN_BIG_WINDOW),      all: toList(batters,      RUN_MILESTONES,      RUN_WINDOW),      achieved: toAchieved(batters,      RUN_BIG) },
    bowling:      { big: toList(bowlers,      WKTS_BIG,      WKTS_BIG_WINDOW),     all: toList(bowlers,      WKTS_MILESTONES,     WKT_WINDOW),      achieved: toAchieved(bowlers,      WKTS_BIG) },
    fours:        { big: toList(foursMap,     FOURS_BIG,     FOURS_BIG_WINDOW),    all: toList(foursMap,     FOURS_MILESTONES,    FOURS_WINDOW),    achieved: toAchieved(foursMap,     FOURS_BIG) },
    sixes:        { big: toList(sixesMap,     SIXES_BIG,     SIXES_BIG_WINDOW),    all: toList(sixesMap,     SIXES_MILESTONES,    SIXES_WINDOW),    achieved: toAchieved(sixesMap,     SIXES_BIG) },
    totalCatches: { big: toList(totalCatches, CATCH_BIG,     CATCH_BIG_WINDOW),    all: toList(totalCatches, CATCH_MILESTONES,    CATCH_WINDOW),    achieved: toAchieved(totalCatches, CATCH_BIG) },
    catches:      { big: toList(catches,      CATCH_BIG,     CATCH_BIG_WINDOW),    all: toList(catches,      CATCH_MILESTONES,    CATCH_WINDOW),    achieved: toAchieved(catches,      CATCH_BIG) },
    keeperCt:     { big: toList(keeperCt,     KEEPERCT_BIG,  KEEPERCT_BIG_WINDOW), all: toList(keeperCt,     KEEPERCT_MILESTONES, KEEPERCT_WINDOW), achieved: toAchieved(keeperCt,     KEEPERCT_BIG) },
    stumpings:    { big: toList(stumpings,    STUMPING_BIG,  STUMPING_BIG_WINDOW), all: toList(stumpings,    STUMPING_MILESTONES, STUMPING_WINDOW), achieved: toAchieved(stumpings,    STUMPING_BIG) },
    runOuts:      { big: toList(runouts,      RUNOUT_BIG,    RUNOUT_BIG_WINDOW),   all: toList(runouts,      RUNOUT_MILESTONES,   RUNOUT_WINDOW),   achieved: toAchieved(runouts,      RUNOUT_BIG) },
    mom:          { big: toList(momMap,       MOM_BIG,       MOM_BIG_WINDOW),      all: toList(momMap,       MOM_MILESTONES,      MOM_WINDOW),      achieved: toAchieved(momMap,       MOM_BIG) },
    fastest: {
      batting:     toFastest(fastBat,        FAST_RUN),
      bowling:     toFastest(fastBowl,       FAST_WKTS),
      points:      toFastest(fastPts,        FAST_PTS),
      fours:       toFastest(fastFours,      FAST_FOURS),
      sixes:       toFastest(fastSixes,      FAST_SIXES),
      mom:         toFastest(fastMom,        FAST_MOM),
      fieldCatch:  toFastest(fastFieldCt,    FAST_CATCH),
      keeperCatch: toFastest(fastKeeperCt,   FAST_CATCH),
      totalCatch:  toFastest(fastTotalCatch, FAST_CATCH),
      stumpings:   toFastest(fastStumping,   FAST_STUMPING),
      runOuts:     toFastest(fastRunOut,     FAST_RUNOUT),
    },
    topOvers,
    fastest50s: fastest50s.sort((a, b) => a.balls - b.balls || b.runs - a.runs).slice(0, 20),
    gameChangers: {
      rescuers:  toGameChangers(rescuers),
      defenders: toGameChangers(defenders),
    },
    defendedLowRR,
    chasedHighRR,
    matchRescuers,
    rivalries: {      dismissals: toTopPairs(dismissalsByPair),
      sixes:      toTopPairs(sixesByPair),
      fours:      toTopPairs(foursByPair),
    },
    leastWides:   Object.entries(widesMap)  .filter(([n]) => (bowlerMatchCount[n]||0) >= 5).map(([name,count])=>({name,count,matches:bowlerMatchCount[name]})).sort((a,b)=>a.count-b.count),
    leastNoBalls: Object.entries(noBallsMap).filter(([n]) => (bowlerMatchCount[n]||0) >= 5).map(([name,count])=>({name,count,matches:bowlerMatchCount[name]})).sort((a,b)=>a.count-b.count),
    disciplined: Object.entries(bowlerBalls)
      .filter(([n]) => (bowlerMatchCount[n]||0) >= 5 && bowlerBalls[n] >= 50)
      .map(([name, b]) => {
        const extras = (widesMap[name]||0) + (noBallsMap[name]||0);
        const pct = Math.round(extras / b * 1000) / 10;
        return { name, extras, balls: b, pct, wides: widesMap[name]||0, noBalls: noBallsMap[name]||0 };
      })
      .sort((a, b) => a.pct - b.pct),
    dotBalls: Object.entries(dotBallsMap)
      .filter(([n]) => (bowlerMatchCount[n]||0) >= 5 && bowlerBalls[n] >= 100)
      .map(([name, d]) => ({ name, dots: d, balls: bowlerBalls[name], pct: Math.round(d / bowlerBalls[name] * 1000) / 10 }))
      .sort((a, b) => b.pct - a.pct),
    sixesOffPct: Object.entries(sixesOff)
      .filter(([n]) => (commBalls[n]||0) >= 100)
      .map(([name, s]) => ({ name, sixes: s, balls: commBalls[name], pct: Math.round(s / commBalls[name] * 1000) / 10 }))
      .sort((a, b) => a.pct - b.pct),
    foursOffPct: Object.entries(foursOff)
      .filter(([n]) => (commBalls[n]||0) >= 100)
      .map(([name, f]) => ({ name, fours: f, balls: commBalls[name], pct: Math.round(f / commBalls[name] * 1000) / 10 }))
      .sort((a, b) => a.pct - b.pct),
    captainStats: Object.entries(captainStats)
      .map(([name, s]) => ({
        name,
        wins: s.wins,
        losses: s.losses,
        total: s.wins + s.losses,
        winPct: s.wins + s.losses > 0 ? Math.round(s.wins / (s.wins + s.losses) * 100) : 0,
        against: Object.entries(s.against).map(([opp, r]) => ({
          opponent: opp,
          wins: r.wins,
          losses: r.losses,
          total: r.wins + r.losses,
          winPct: r.wins + r.losses > 0 ? Math.round(r.wins / (r.wins + r.losses) * 100) : 0,
        })).sort((a, b) => b.total - a.total),
      }))
      .sort((a, b) => b.total - a.total),
    playerWinPct: Object.entries(playerWinPct)
      .filter(([, s]) => s.played >= 3)
      .map(([name, s]) => ({
        name,
        played: s.played,
        won: s.won,
        winPct: Math.round(s.won / s.played * 100),
      }))
      .sort((a, b) => b.winPct - a.winPct || b.played - a.played),
    biggestDefeats: {
      byRuns:    biggestDefeats.filter(d => d.type === 'runs').sort((a, b) => b.margin - a.margin).slice(0, 10),
      byWickets: biggestDefeats.filter(d => d.type === 'wickets').sort((a, b) => b.margin - a.margin || a.date.localeCompare(b.date)).slice(0, 10),
    },
    rankingHistory,
    rankingTimeline,
    topMatchPerformances: [...topMatchPerformances].sort((a, b) => b.pts - a.pts),
    battingRankHistory:  toRankHistory(batLongest, batMatchesAt1),
    battingRankTimeline:  batTimeline,
    bowlingRankHistory:  toRankHistory(bowlLongest, bowlMatchesAt1),
    bowlingRankTimeline:  bowlTimeline,
    fieldingRankHistory: toRankHistory(fieldLongest, fieldMatchesAt1),
    fieldingRankTimeline: fieldTimeline,
  };

  fs.writeFileSync('milestones.json', JSON.stringify(output, null, 2));
  console.log('milestones.json written —',
    output.batting.all.length, 'batting,',
    output.bowling.all.length, 'bowling,',
    output.catches.all.length, 'catches,',
    output.keeperCt.all.length, 'keeper catches,',
    output.stumpings.all.length, 'stumpings,',
    output.runOuts.all.length, 'run-outs'
  );
})();
