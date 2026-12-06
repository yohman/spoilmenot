/*
 * Watch Index v2 values sustained pressure and uncertainty, while preserving a
 * clear signal for the rare goal-frenzy match. Components are bounded so raw
 * provider values cannot overwhelm an upset, comeback, or late winner.
 */
window.WatchScore = (() => {
  const WEIGHTS = { action: 27, drama: 28, competitiveness: 20, surpriseContext: 25 };
  const clamp = (value, low = 0, high = 100) => Math.max(low, Math.min(high, value));
  const round = value => Math.round(clamp(value));
  const saturate = (value, knee) => 100 * (1 - Math.exp(-Math.max(0, value) / knee));
  const balanced = (left, right) => {
    const total = Number(left) + Number(right);
    return total > 0 ? 1 - Math.abs(left - right) / total : 0;
  };

  const STAT_ALIASES = {
    shots: ['shots', 'totalshots', 'shotstotal'],
    shotsOnTarget: ['shotsontarget', 'shotsongoal', 'shotsontargettotal'],
    saves: ['saves', 'goalkeepersaves'],
    corners: ['corners', 'cornerkicks', 'totalcorners'],
    fouls: ['fouls', 'foulscommitted', 'totalfouls'],
    boxTouches: ['touchesinoppositionbox', 'touchesinoppositionarea', 'touchesinthebox', 'touchesinbox']
  };
  const statKey = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const statNumber = value => {
    const found = String(value ?? '').match(/-?\d+(?:\.\d+)?/);
    return found ? Number(found[0]) : null;
  };

  function statistics(game) {
    if (game.boxScoreStats) return game.boxScoreStats;
    const teams = game.summary?.boxscore?.teams || game.summary?.boxscore?.teamStats || [];
    const result = { home: {}, away: {} };
    teams.forEach((team, index) => {
      const id = String(team.team?.id || team.id || '');
      const side = id && id === String(game.homeId) ? 'home' : id && id === String(game.awayId) ? 'away' : index === 0 ? 'home' : 'away';
      (team.statistics || team.stats || []).forEach(stat => {
        const key = statKey(stat.name || stat.label || stat.displayName);
        const value = statNumber(stat.displayValue ?? stat.value);
        if (value === null) return;
        Object.entries(STAT_ALIASES).forEach(([name, aliases]) => {
          if (aliases.includes(key)) result[side][name] = value;
        });
      });
    });
    return result;
  }

  function soccerClock(value) {
    const text=String(value||''),added=text.match(/(\d+)\s*['’′]?\s*\+\s*(\d+)/),plain=text.match(/\d+/);
    const base=Number((added||plain)?.[added?1:0]);
    return {minute:plain?base+(added?Number(added[2]):0):null,base,stoppage:!!added};
  }

  function scoreTimeline(game) {
    const homeId = String(game.homeId || ''), awayId = String(game.awayId || '');
    let home = 0, away = 0;
    return (game.events || []).filter(event => event.type === 'goal').map(event=>{
      const clock=soccerClock(event.clock),minute=clock.minute??event.minute;
      return {...event,minute,stoppage:event.stoppage||clock.stoppage,phase:Number(event.period?.number||event.period)||(clock.base<=45||minute<=45?1:2)};
    }).filter(event=>Number.isFinite(event.minute))
      .sort((a, b) => a.phase-b.phase || a.minute - b.minute).map(event => {
        const before = { home, away };
        const suppliedHome = Number(event.homeScore), suppliedAway = Number(event.awayScore);
        if (Number.isFinite(suppliedHome) && Number.isFinite(suppliedAway) && (suppliedHome || suppliedAway)) {
          home = suppliedHome; away = suppliedAway;
        } else if (String(event.teamId) === homeId) home += 1;
        else if (String(event.teamId) === awayId) away += 1;
        else return null; // Never invent state for an unassigned own goal.
        return { ...event, before, after: { home, away } };
      }).filter(Boolean);
  }

  function actionScore(game, stats) {
    const parts = [];
    const add = (name, knee, weight) => {
      const home = stats.home[name], away = stats.away[name];
      if (!Number.isFinite(home) || !Number.isFinite(away)) return;
      // Pressure from both teams is materially more watchable than one-sided volume.
      parts.push({ value: saturate(home + away, knee) * (0.5 + 0.5 * balanced(home, away)), weight });
    };
    add('shotsOnTarget', 9, 0.48);
    add('saves', 7, 0.22);
    add('shots', 24, 0.16);
    add('corners', 11, 0.08);
    add('boxTouches', 26, 0.06);
    const goals = Math.max(0, Number(game.homeScore) + Number(game.awayScore));
    const margin = Math.abs(Number(game.homeScore) - Number(game.awayScore));
    // A modest event floor permits incomplete box scores without mistaking goals for action.
    const goalActivity = clamp(8 + goals * 11 + (margin <= 1 ? 8 : 0), 8, 65);
    if (!parts.length) return goalActivity;
    const pressure = parts.reduce((sum, part) => sum + part.value * part.weight, 0) / parts.reduce((sum, part) => sum + part.weight, 0);
    return clamp(pressure * 0.88 + goalActivity * 0.12);
  }

  // A nine-goal match with a hat trick is memorable even when one team owns the
  // shot count. The pressure component above intentionally rewards balance, so
  // use a separate, capped floor for exceptional attacking spectacles. This
  // keeps 90+ territory for matches that combine spectacle with a major upset,
  // comeback, or late decisive twist.
  function spectacleScore(game, stats, timeline) {
    const goals = Math.max(0, Number(game.homeScore) + Number(game.awayScore));
    const margin = Math.abs(Number(game.homeScore) - Number(game.awayScore));
    const homeShots = Number(stats.home.shots), awayShots = Number(stats.away.shots);
    const totalShots = Number.isFinite(homeShots) && Number.isFinite(awayShots) ? homeShots + awayShots : null;
    const scorerCounts = new Map();
    timeline.forEach(goal => {
      if (goal.ownGoal || !goal.scorer) return;
      const scorer = String(goal.scorer).trim();
      if (!scorer) return;
      const key = `${goal.teamId || ''}:${scorer.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      scorerCounts.set(key, (scorerCounts.get(key) || 0) + 1);
    });
    const hatTricks = [...scorerCounts.values()].filter(count => count >= 3).length;

    // Four goals is entertaining; from there, every extra goal raises the
    // spectacle floor. A 7–2 result begins at 70 before the shot-volume and
    // hat-trick signals lift it to the low 80s.
    let floor = goals >= 4 ? 40 + (goals - 3) * 5 : 0;
    if (floor && totalShots >= 35) floor += 4;
    else if (floor && totalShots >= 30) floor += 3;
    else if (floor && totalShots >= 24) floor += 1;
    if (floor && hatTricks) floor += 4;
    if (floor && goals >= 7 && margin >= 3) floor += 2;

    return {
      score: clamp(floor, 0, 80),
      goals,
      totalShots,
      hatTricks
    };
  }

  function scoreAt(timeline, minute) {
    let home = 0, away = 0;
    timeline.forEach(goal => { if (goal.minute <= minute) ({ home, away } = goal.after); });
    return { home, away };
  }

  function dramaScore(game, timeline) {
    let drama = 18, leadChanges = 0, equalizers = 0;
    timeline.forEach(goal => {
      const beforeDiff = goal.before.home - goal.before.away, afterDiff = goal.after.home - goal.after.away;
      const madeLevel = beforeDiff !== 0 && afterDiff === 0;
      const changedLeader = beforeDiff !== 0 && afterDiff !== 0 && Math.sign(beforeDiff) !== Math.sign(afterDiff);
      const tookLead = beforeDiff === 0 && afterDiff !== 0;
      const reducedLargeLead = Math.abs(beforeDiff) >= 2 && Math.abs(afterDiff) < Math.abs(beforeDiff);
      if (madeLevel) { drama += 22; equalizers += 1; }
      else if (changedLeader) { drama += 25; leadChanges += 1; }
      else if (tookLead) drama += 8;
      else if (reducedLargeLead) drama += 6;
      if (goal.minute >= 76) drama += 8;
      if (goal.minute >= 86) drama += 7;
      if (goal.stoppage) drama += 11;
      if (goal.minute >= 85 && Math.abs(afterDiff) === 1) drama += 7;
    });
    // Several scoring incidents make a match less inert even when one side controls it.
    // This is deliberately small and capped: goal count alone cannot create a great score.
    if (timeline.length >= 3) drama += 12;
    (game.events || []).filter(event => ['red', 'penalty'].includes(event.type)).forEach(event => {
      if (!Number.isFinite(event.minute)) return;
      const state = scoreAt(timeline, event.minute), close = Math.abs(state.home - state.away) <= 1;
      const missed = /missed|saved|off target/i.test(event.text || '');
      if (event.type === 'red') drama += close ? 9 : 3;
      if (event.type === 'penalty') drama += missed ? 9 : close ? 5 : 2;
    });
    const targetSign = Math.sign(Number(game.homeScore) - Number(game.awayScore));
    const comebackWinner = targetSign !== 0 && timeline.some(goal => Math.sign(goal.after.home - goal.after.away) === -targetSign && Math.abs(goal.after.home - goal.after.away) >= 2);
    if (game.comeback || comebackWinner) drama += 14;
    const shotsOnTarget = (statistics(game).home.shotsOnTarget || 0) + (statistics(game).away.shotsOnTarget || 0);
    if (shotsOnTarget >= 12 && balanced(statistics(game).home.shotsOnTarget, statistics(game).away.shotsOnTarget) >= 0.7) drama += 14;
    return { score: clamp(drama), leadChanges, equalizers, comebackWinner };
  }

  // Match-defining recoveries must survive averaging with quiet earlier play.
  // Derive these from the scoring sequence, never team names or final margin alone.
  function comebackStory(game,timeline) {
    const result={floor:0,reason:null,deficit:0};
    const final=timeline.at(-1)?.after;
    if(!final||final.home!==Number(game.homeScore)||final.away!==Number(game.awayScore))return result;
    for(const side of ['home','away']){
      const other=side==='home'?'away':'home';
      let deepest=0,deficitMinute=0;
      for(const goal of timeline){
        const deficit=goal.after[other]-goal.after[side];
        if(deficit>deepest){deepest=deficit;deficitMinute=goal.minute;}
        if(deepest<2||goal.after[side]!==goal.after[other]||goal.before[side]>=goal.before[other]||final[side]<final[other])continue;
        const late=goal.phase===2&&goal.minute>=86,rapid=goal.minute-deficitMinute<=20;
        const floor=(deepest>=3?90:final[side]>final[other]?90:82)+(late?4:0)+(deepest>=3&&rapid?2:0);
        if(floor>result.floor)Object.assign(result,{floor,deficit:deepest,reason:`${deepest}-goal comeback${final[side]===final[other]?' to draw':' win'}${late?' with a late equalizer':''}`});
      }
      const regulation=timeline.filter(goal=>goal.phase<=2&&goal.minute<=90).at(-1)?.after||{home:0,away:0};
      const lateGoals=timeline.filter(goal=>goal.phase===2&&goal.minute>90&&goal.after[side]>goal.before[side]);
      if(regulation[side]<regulation[other]&&final[side]>final[other]&&lateGoals.length>=2){
        Object.assign(result,{floor:Math.max(result.floor,96),deficit:Math.max(result.deficit,regulation[other]-regulation[side]),reason:'Stoppage-time turnaround: trailing at 90 minutes to victory'});
      }
    }
    return result;
  }

  // A side that climbs back from two down has created a distinct match story.
  // When that recovery is cruelly undone by a final-ten-minute winner, the
  // weighted drama score is often already capped at 100; retain this extra
  // narrative signal outside that cap. An actual underdog comeback win earns a
  // smaller final lift beyond contextScore and comebackWinner.
  function comebackDenialBonus(game, timeline) {
    const deepestDeficit = { home: 0, away: 0 };
    let recovery = null;
    timeline.forEach(goal => {
      const difference = goal.after.home - goal.after.away;
      deepestDeficit.home = Math.max(deepestDeficit.home, -difference);
      deepestDeficit.away = Math.max(deepestDeficit.away, difference);
      const madeLevel = goal.before.home !== goal.before.away && goal.after.home === goal.after.away;
      if (!madeLevel) return;
      const side = goal.before.home < goal.before.away ? 'home' : 'away';
      if (deepestDeficit[side] >= 2) recovery = { side, minute: goal.minute };
    });
    if (!recovery) return { score: 0, recovery: null, denied: false, completed: false, underdog: false };
    const finalGoal = timeline.at(-1);
    const finalWinner = finalGoal && finalGoal.before.home === finalGoal.before.away && finalGoal.after.home !== finalGoal.after.away
      ? finalGoal.after.home > finalGoal.after.away ? 'home' : 'away'
      : null;
    const recoveryRank = Number(game[`${recovery.side}Rank`]);
    const opponent = recovery.side === 'home' ? 'away' : 'home';
    const opponentRank = Number(game[`${opponent}Rank`]);
    const underdog = Number.isFinite(recoveryRank) && Number.isFinite(opponentRank) && recoveryRank - opponentRank >= 12;
    const completed = finalWinner === recovery.side;
    if (completed) return { score: underdog ? 4 : 0, recovery, denied: false, completed: true, underdog };
    const denied = !!finalWinner && finalWinner !== recovery.side && finalGoal.minute >= 86;
    if (!denied) return { score: 0, recovery, denied: false, completed: false, underdog };
    // Five points recognizes erasing two goals; four reflects the late second
    // twist; the final three reserve the full lift for a genuine table gulf.
    return { score: 9 + (underdog ? 3 : 0), recovery, denied: true, completed: false, underdog };
  }

  function competitivenessScore(game, timeline, stats) {
    const end = 95;
    let prior = 0, tied = 0, withinOne = 0, settled = 0;
    [...timeline, { minute: end }].forEach(point => {
      const minute = clamp(point.minute, prior, end), duration = minute - prior;
      const state = scoreAt(timeline, prior === 0 ? 0 : prior + 0.01), difference = Math.abs(state.home - state.away);
      if (difference === 0) tied += duration;
      if (difference <= 1) withinOne += duration;
      if (difference >= 2) settled += duration;
      prior = minute;
    });
    const finalDiff = Math.abs(Number(game.homeScore) - Number(game.awayScore));
    const late = scoreAt(timeline, 75);
    const homeSot = stats.home.shotsOnTarget || 0, awaySot = stats.away.shotsOnTarget || 0;
    const pressureBalance = balanced(homeSot, awaySot);
    let score = 19 + tied / end * 34 + withinOne / end * 28 + (finalDiff <= 1 ? 10 : 0) + (Math.abs(late.home - late.away) <= 1 ? 10 : 0) + pressureBalance * 7 - settled / end * 23;
    // A 0–0 is only competitive television when chance creation supports the tension.
    // Without shots on target and saves, a long deadlock should not inherit a high score.
    if (Number(game.homeScore) + Number(game.awayScore) === 0) {
      const pressureEvidence = clamp((homeSot + awaySot + (stats.home.saves || 0) + (stats.away.saves || 0)) / 24, 0, 1);
      score *= 0.10 + pressureEvidence * 0.90;
    }
    return clamp(score);
  }

  function contextScore(game) {
    const table=(game.summary?.standings?.groups||[]).flatMap(group=>group.standings?.entries||[]);
    const tableRank=side=>{const index=table.findIndex(entry=>String(entry.id||entry.team?.id)===String(game[`${side}Id`]));return index>=0?index+1:NaN};
    const homeRank = Number(game.homeRank)||tableRank('home'), awayRank = Number(game.awayRank)||tableRank('away');
    let value = null;
    if (Number.isFinite(homeRank) && Number.isFinite(awayRank)) {
      const winner = Number(game.homeScore) === Number(game.awayScore) ? null : Number(game.homeScore) > Number(game.awayScore) ? 'home' : 'away';
      const gap = Math.abs(homeRank - awayRank);
      const underdogWon = winner === 'home' ? homeRank > awayRank : winner === 'away' ? awayRank > homeRank : false;
      value = 35 + (gap <= 4 ? 26 : 8) + (underdogWon ? saturate(gap, 7) * 0.55 : 0);
    }
    // Existing context reflects table proximity / stakes; it is not falsely labelled an upset.
    if (Number.isFinite(game.contextScore)) {
      const fixtureContext = 35 + game.contextScore * 0.45;
      value = value === null ? fixtureContext : Math.max(value, fixtureContext);
    }
    return value === null ? null : clamp(value);
  }

  // A lopsided match is normally less compelling, but that logic reverses
  // when the side being dismantled is a title-level favourite. Table position
  // supplies the surprise; the winning margin shows whether it was a narrow
  // accident or a genuinely memorable upset.
  function upsetScore(game) {
    const table=(game.summary?.standings?.groups||[]).flatMap(group=>group.standings?.entries||[]);
    const stat=(entry,name)=>Number(entry.stats?.find(item=>item.name===name)?.value);
    const competitors=game.summary?.header?.competitions?.[0]?.competitors||[];
    const recordFor=side=>String((competitors.find(team=>team.homeAway===side)?.record||[]).find(row=>row.type==='total')?.summary||'').split('-').map(Number);
    // Undo this match in its retained table snapshot: an upset itself lifts
    // the underdog's post-match rank, hiding how surprising the win was.
    const snapshotIncludesResult=['home','away'].every(side=>{const entry=table.find(row=>String(row.id||row.team?.id)===String(game[`${side}Id`])),record=recordFor(side);return entry&&record.length===3&&record.every(Number.isFinite)&&stat(entry,'gamesPlayed')===record.reduce((a,b)=>a+b,0)});
    const preTable=table.map(entry=>{const side=String(entry.id||entry.team?.id)===String(game.homeId)?'home':String(entry.id||entry.team?.id)===String(game.awayId)?'away':'';const diff=side==='home'?Number(game.homeScore)-Number(game.awayScore):Number(game.awayScore)-Number(game.homeScore);return {entry,points:stat(entry,'points')-(snapshotIncludesResult&&side?(diff>0?3:diff===0?1:0):0),gd:stat(entry,'pointDifferential')-(snapshotIncludesResult&&side?diff:0)};}).sort((a,b)=>b.points-a.points||b.gd-a.gd);
    const rank=side=>{const index=preTable.findIndex(({entry})=>String(entry.id||entry.team?.id)===String(game[`${side}Id`]));return index>=0?index+1:Number(game[`${side}Rank`])};
    const homeRank=rank('home'),awayRank=rank('away');
    const homeScore = Number(game.homeScore), awayScore = Number(game.awayScore);
    if (![homeScore, awayScore].every(Number.isFinite) || homeScore === awayScore) return null;
    const winner = homeScore > awayScore ? 'home' : 'away', winnerRank = winner === 'home' ? homeRank : awayRank;
    const loserRank = winner === 'home' ? awayRank : homeRank, rankGap = winnerRank - loserRank;
    const margin = Math.abs(homeScore - awayScore);
    const decisive = margin >= 3 ? 7 : margin === 2 ? 4 : 0;
    let tableScore = null;
    if ([homeRank, awayRank].every(Number.isFinite) && rankGap >= 3) {
      const eliteFavourite = loserRank <= 1 ? 7 : loserRank <= 3 ? 5 : loserRank <= 6 ? 2 : 0;
      const gulf = saturate(rankGap, 7) * 0.18;
      tableScore = 58 + eliteFavourite + gulf + decisive;
    }
    const loserSide=winner==='home'?'away':'home';
    const loser=(game.summary?.header?.competitions?.[0]?.competitors||[]).find(team=>team.homeAway===loserSide);
    const record=(loser?.record||loser?.records||[]).find(row=>row.type==='total')?.summary;
    const recordParts=String(record||'').split('-').map(Number);
    // The match-summary record includes this result: remove this loss only
    // from that match-specific snapshot, never from today's live standings.
    const previouslyUnbeaten=recordParts.length===3&&recordParts.every(Number.isFinite)&&recordParts[2]===1&&recordParts.reduce((a,b)=>a+b,0)>=6;
    if(loserRank===1&&winnerRank>=11&&rankGap>=8)tableScore=Math.max(tableScore||0,87+(previouslyUnbeaten?3:0)+Math.min(3,decisive));
    // Post-match tables can erase the pre-match gulf. ESPN's retained opening
    // odds tell us which side was actually expected to win at kickoff.
    const market = game.summary?.pickcenter?.[0], winnerOdds = market?.[`${winner}TeamOdds`], loserOdds = market?.[`${loserSide}TeamOdds`];
    let marketScore = null;
    if (winnerOdds?.underdog === true && loserOdds?.favorite === true) {
      const line = Math.abs(Number(loserOdds.moneyLine));
      const favouriteStrength = Number.isFinite(line) ? clamp((line - 110) / 35, 0, 6) : 2;
      marketScore = 72 + decisive + favouriteStrength;
    }
    const score = Math.max(tableScore || 0, marketScore || 0);
    return score ? { score: clamp(score, 0, 94), winner, winnerRank, loserRank, rankGap, margin, previouslyUnbeaten, marketUpset: marketScore !== null } : null;
  }

  // Some fixtures carry their own stakes before a ball is kicked. Keep this
  // deliberately curated rather than guessing from city names: it prevents a
  // generic local fixture from being presented as a derby. The additional
  // points only apply when the fixture also has title-level table stakes or a
  // genuine flashpoint, so rivalry alone cannot turn a quiet match into a
  // "must see" recommendation.
  const RIVALRY_PAIRS = [
    ['atletico madrid', 'real madrid'], ['barcelona', 'real madrid'],
    ['arsenal', 'tottenham hotspur'], ['liverpool', 'everton'],
    ['manchester city', 'manchester united'], ['ac milan', 'inter milan'],
    ['roma', 'lazio'], ['bayern munich', 'borussia dortmund']
  ];
  const teamKey = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const rivalryScore = (game, stats) => {
    if (game.sport && game.sport !== 'soccer') return { score: 0, derby: false, titleStakes: false, flashpoint: false };
    const home = teamKey(game.home), away = teamKey(game.away);
    const derby = RIVALRY_PAIRS.some(([left, right]) => (home === teamKey(left) && away === teamKey(right)) || (home === teamKey(right) && away === teamKey(left)));
    if (!derby) return { score: 0, derby: false, titleStakes: false, flashpoint: false };
    const homeRank = Number(game.homeRank), awayRank = Number(game.awayRank);
    const titleStakes = Number.isFinite(homeRank) && Number.isFinite(awayRank) && Math.max(homeRank, awayRank) <= 6;
    const events = game.events || [];
    const flashpoint = events.some(event => event.type === 'red' || event.type === 'penalty') || ((stats.home.fouls || 0) + (stats.away.fouls || 0) >= 24);
    return { score: 6 + (titleStakes ? 3 : 0) + (flashpoint ? 2 : 0), derby, titleStakes, flashpoint };
  };

  function combine(parts) {
    const active = parts.filter(part => Number.isFinite(part.value));
    const weight = active.reduce((sum, part) => sum + part.weight, 0);
    return round(active.reduce((sum, part) => sum + part.value * part.weight, 0) / weight);
  }

  function score(game) {
    const home = Number(game.homeScore), away = Number(game.awayScore);
    if (!Number.isFinite(home) || !Number.isFinite(away)) return null;
    const stats = statistics(game), timeline = scoreTimeline(game);
    const drama = dramaScore(game, timeline), competitiveness = competitivenessScore(game, timeline, stats);
    const context = contextScore(game), action = actionScore(game, stats), comebackDenial = comebackDenialBonus(game, timeline), upset = upsetScore(game), rivalry = rivalryScore(game, stats);
    const spectacle = spectacleScore(game, stats, timeline),comeback=comebackStory(game,timeline);
    const baseScore = combine([
      { value: action, weight: WEIGHTS.action }, { value: drama.score, weight: WEIGHTS.drama },
      { value: competitiveness, weight: WEIGHTS.competitiveness }, { value: context, weight: WEIGHTS.surpriseContext }
    ]);
    // A team overturning a two-goal deficit to win is a distinctive match arc.
    const narrativeScore = baseScore + (drama.comebackWinner ? 14 : 0) + comebackDenial.score + rivalry.score;
    const watchScore = round(Math.max(narrativeScore, spectacle.score, upset?.score || 0,comeback.floor));
    return {
      watchScore, action: round(action), drama: round(drama.score), competitiveness: round(competitiveness),
      // Kept as a compatibility alias for older UI code.
      exceptional: round(competitiveness), surpriseContext: context === null ? null : round(context),
      available: ['action', 'drama', 'competitiveness', ...(context === null ? [] : ['surpriseContext'])],
      diagnostics: { goals: timeline.length, leadChanges: drama.leadChanges, equalizers: drama.equalizers, comebackWinner: drama.comebackWinner, comebackDenial, comeback, upset, rivalry, spectacle, stats }
    };
  }

  function reasons(game, result = score(game)) {
    const timeline = scoreTimeline(game), reasons = [];
    if(result?.diagnostics?.comeback?.reason)reasons.push(result.diagnostics.comeback.reason);
    if (result?.diagnostics?.leadChanges) reasons.push('Lead changed hands');
    if (result?.diagnostics?.equalizers) reasons.push('An equalizer changed the match');
    if (result?.diagnostics?.comebackDenial?.completed && result.diagnostics.comebackDenial.underdog) reasons.push('Two-goal underdog comeback');
    if (result?.diagnostics?.comebackDenial?.denied) reasons.push(result.diagnostics.comebackDenial.underdog ? 'Underdog comeback denied late' : 'Two-goal comeback denied late');
    if (result?.diagnostics?.upset) reasons.push(result.diagnostics.upset.margin >= 2 ? 'Decisive upset of a top-ranked side' : 'Major table upset');
    if (result?.diagnostics?.rivalry?.derby) reasons.push(result.diagnostics.rivalry.flashpoint ? 'High-stakes derby with a flashpoint' : 'High-stakes derby');
    if (timeline.some(goal => goal.stoppage)) reasons.push('Goal in stoppage time');
    else if (timeline.some(goal => goal.minute >= 86)) reasons.push('Late decisive moment');
    if ((game.events || []).some(event => event.type === 'red')) reasons.push('Red-card turning point');
    const stats = result?.diagnostics?.stats || statistics(game);
    const spectacle = result?.diagnostics?.spectacle || spectacleScore(game, stats, timeline);
    if (spectacle.goals >= 7) reasons.push(`${spectacle.goals}-goal spectacle`);
    if (spectacle.hatTricks) reasons.push('Hat trick');
    if (Number.isFinite(spectacle.totalShots) && spectacle.totalShots >= 30) reasons.push(`${spectacle.totalShots} total shots`);
    if (Number(stats.home.shotsOnTarget) + Number(stats.away.shotsOnTarget) >= 10) reasons.push('High-pressure chance creation');
    if (!reasons.length && Math.abs(Number(game.homeScore) - Number(game.awayScore)) <= 1) reasons.push('A closely contested league match');
    if (!reasons.length) reasons.push('A match shaped by its decisive moments');
    return reasons.slice(0, 4);
  }

  function validate() {
    const game = (label, homeScore, awayScore, events = [], boxScoreStats, contextScore) => ({ label, homeScore, awayScore, homeId: 'h', awayId: 'a', events, boxScoreStats, contextScore });
    const goal = (minute, teamId, homeScore, awayScore, extra = {}) => ({ type: 'goal', minute, teamId, homeScore, awayScore, ...extra });
    const pressure = (home, away) => ({ home, away });
    const cases = [
      game('0–0, sustained pressure', 0, 0, [], pressure({ shots: 18, shotsOnTarget: 8, saves: 7, corners: 8 }, { shots: 17, shotsOnTarget: 7, saves: 8, corners: 7 })),
      game('0–0, quiet', 0, 0, [], pressure({ shots: 4, shotsOnTarget: 1 }, { shots: 3, shotsOnTarget: 1 })),
      game('1–0, late winner', 1, 0, [goal(88, 'h', 1, 0)]),
      game('4–0, routine blowout', 4, 0, [goal(9, 'h', 1, 0), goal(21, 'h', 2, 0), goal(35, 'h', 3, 0), goal(68, 'h', 4, 0)]),
      game('2–2, late equalizer', 2, 2, [goal(14, 'h', 1, 0), goal(37, 'a', 1, 1), goal(64, 'h', 2, 1), goal(89, 'a', 2, 2)]),
      game('3–2, comeback and late winner', 3, 2, [goal(9, 'a', 0, 1), goal(22, 'a', 0, 2), goal(49, 'h', 1, 2), goal(72, 'h', 2, 2), goal(91, 'h', 3, 2, { stoppage: true })]),
      { ...game('Underdog 2–0 recovery denied at 90', 2, 3, [goal(25, 'a', 0, 1), goal(33, 'a', 0, 2), goal(71, 'h', 1, 2), goal(83, 'h', 2, 2), goal(90, 'a', 2, 3)], pressure({ shots: 11, shotsOnTarget: 3, saves: 2 }, { shots: 20, shotsOnTarget: 4, saves: 1 })), homeRank: 20, awayRank: 1 },
      { ...game('Underdog completes a 2–0 recovery at 90', 3, 2, [goal(25, 'a', 0, 1), goal(33, 'a', 0, 2), goal(71, 'h', 1, 2), goal(83, 'h', 2, 2), goal(90, 'h', 3, 2)], pressure({ shots: 11, shotsOnTarget: 3, saves: 2 }, { shots: 20, shotsOnTarget: 4, saves: 1 })), homeRank: 20, awayRank: 1 },
      game('Favourite wins narrowly', 1, 0, [goal(32, 'h', 1, 0)], undefined, 42),
      { ...game('Major underdog upset', 1, 0, [
        { type: 'red', minute: 74, teamId: 'a', text: 'Red card' },
        { type: 'penalty', minute: 79, teamId: 'h', text: 'Penalty saved' }, goal(83, 'h', 1, 0)
      ], pressure({ shots: 18, shotsOnTarget: 8, saves: 8, corners: 7 }, { shots: 17, shotsOnTarget: 8, saves: 8, corners: 7 }), 72), homeRank: 19, awayRank: 1 },
      { ...game('Top-ranked favourite beaten 3–0', 3, 0, [goal(31, 'h', 1, 0), goal(45, 'h', 2, 0), goal(57, 'h', 3, 0)], pressure({ shots: 17, shotsOnTarget: 5, saves: 2 }, { shots: 11, shotsOnTarget: 2, saves: 2 })), homeRank: 8, awayRank: 1 }
    ];
    const rows = cases.map(sample => {
      const result = score(sample);
      return { Game: sample.label, Total: result.watchScore, Action: result.action, Drama: result.drama, Competitiveness: result.competitiveness, 'Context / surprise': result.surpriseContext ?? 'unavailable' };
    });
    console.table(rows);
    return rows;
  }

  return { score, reasons, validate, statistics, soccerClock, weights: WEIGHTS };
})();
