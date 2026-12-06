const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.join(__dirname,'..'),context={window:{},console};vm.createContext(context);
for(const file of ['watchScore','data'])vm.runInContext(fs.readFileSync(path.join(root,'js',file+'.js'),'utf8'),context);
const {WatchScore:watch,EPLData:data}=context.window;
const fixtures=require('./fixtures/soccer-comebacks.json');
(async()=>{
  for(const [index,fixture] of fixtures.entries()){
    context.fetch=async()=>({ok:true,json:async()=>fixture.summary});
    const [home,away]=['home','away'].map(side=>fixture.summary.header.competitions[0].competitors.find(t=>t.homeAway===side));
    const game={id:fixture.id,leagueId:'epl',sport:'soccer',homeId:home.team.id,awayId:away.team.id,homeScore:Number(home.score),awayScore:Number(away.score),completed:true};
    await data.enrich(game);
    const result=watch.score(game);
    assert.equal(game.events.at(-1).minute,index===0?96:95);
    assert.equal(game.events.at(-1).stoppage,true);
    assert.equal(result.watchScore,index===0?96:94);
    assert(watch.reasons(game,result).some(r=>/comeback|turnaround/.test(r)));
    const mirrored={...game,homeId:game.awayId,awayId:game.homeId,homeScore:game.awayScore,awayScore:game.homeScore};
    assert.equal(watch.score(mirrored).diagnostics.comeback.floor,result.diagnostics.comeback.floor,'works for either home or away team');
    console.log(`PASS: ${home.team.displayName} ${home.score}–${away.score} ${away.team.displayName}: ${result.watchScore}`);
  }
  for(const [clock,minute] of [["90'+4'",94],['90+6',96],['45 + 3',48],["49'",49]])assert.equal(watch.soccerClock(clock).minute,minute);
  const goal=(minute,teamId,extra={})=>({type:'goal',minute,teamId,...extra});
  const game=events=>({sport:'soccer',homeId:'h',awayId:'a',homeScore:2,awayScore:1,events});
  const routine=game([goal(10,'h'),goal(30,'h'),goal(94,'a')]);
  assert.equal(watch.score(routine).diagnostics.comeback.floor,0,'late consolation does not count as a comeback');
  const extraTime=game([goal(49,'a'),goal(94,'h',{period:3}),goal(96,'h',{period:3})]);
  assert.equal(watch.score(extraTime).diagnostics.comeback.floor,0,'extra time is not second-half added time');
  const incomplete=game([goal(49,'a'),goal(94,'h')]);
  assert.equal(watch.score(incomplete).diagnostics.comeback.floor,0,'incomplete timeline cannot establish a turnaround');
  const firstHalf=game([goal(30,'a'),goal(55,'h',{clock:"45'+10'",period:1}),goal(49,'h',{period:2})]);
  assert.equal(watch.score(firstHalf).diagnostics.equalizers,1,'first-half added time precedes the second half');
  console.log('PASS: added-time clocks, away-side symmetry, consolation/extra-time/incomplete guards and period ordering');
})().catch(error=>{console.error(error);process.exitCode=1});
