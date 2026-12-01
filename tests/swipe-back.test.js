const test=require('node:test');
const assert=require('node:assert/strict');
let gestures;
try{gestures=require('../plugin/ui/swipe-back.js');}catch(_){}
function setup(){
  assert.ok(gestures,'horizontal swipe module exists');
  let clock=0,backs=0,allowed=true;
  const handler=gestures.createSwipeBack({now:()=>clock,canGoBack:()=>allowed,onBack:()=>{backs++;}});
  return {send:(x,y=0,extra={})=>{clock+=16;let prevented=false;handler({deltaX:x,deltaY:y,deltaMode:0,cancelable:true,preventDefault:()=>{prevented=true;},...extra});return prevented;},advance:ms=>{clock+=ms;},allow:value=>{allowed=value;},count:()=>backs};
}
test('rightward horizontal scrolling returns once per continuous gesture including momentum',()=>{
 const env=setup();for(let i=0;i<30;i++)env.send(-12,1);
 assert.equal(env.count(),1);
 env.advance(1000);for(let i=0;i<8;i++)env.send(-12,1);
 assert.equal(env.count(),2);
});
test('vertical scroll, leftward motion, zoom and modified wheel input do not navigate',()=>{
 const env=setup();
 for(const event of [{},{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true}])for(let i=0;i<10;i++)env.send(-2,30,event);
 for(let i=0;i<10;i++)env.send(20,0);
 for(let i=0;i<10;i++)env.send(-20,0,{ctrlKey:true});
 assert.equal(env.count(),0);
});
test('root folders, loading or inactive pages cannot go back',()=>{
 const env=setup();env.allow(false);for(let i=0;i<10;i++)assert.equal(env.send(-20),false);
 assert.equal(env.count(),0);
});
test('editing controls keep their own horizontal gestures',()=>{
 const env=setup();
 for(const tagName of ['INPUT','TEXTAREA','SELECT'])for(let i=0;i<10;i++)env.send(-20,0,{target:{tagName}});
 for(let i=0;i<10;i++)env.send(-20,0,{target:{isContentEditable:true}});
 assert.equal(env.count(),0);
});
test('horizontal scrollers consume movement until the left boundary',()=>{
 const env=setup();const target={tagName:'DIV',scrollWidth:500,clientWidth:100,scrollLeft:40,style:{overflowX:'auto'}};
 for(let i=0;i<10;i++)env.send(-20,0,{target});assert.equal(env.count(),0);
 target.scrollLeft=0;for(let i=0;i<5;i++)env.send(-20,0,{target});assert.equal(env.count(),1);
});
test('tiny jitter never accumulates across separate scroll sessions',()=>{
 const env=setup();for(let i=0;i<20;i++){env.send(-8);env.advance(400);}
 assert.equal(env.count(),0);
});
