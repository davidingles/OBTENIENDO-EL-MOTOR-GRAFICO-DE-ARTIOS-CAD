const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const VectorCAD=require('../vector-cad'),DielineEngine=require('../dieline-engine');
function model(){
  const polygon=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
  const bounds={minX:0,minY:0,maxX:100,maxY:100,width:100,height:100};
  return {faces:[{id:0,polygon,holes:[],bounds,centroid:{x:50,y:50},label:'Base',role:'BODY'}],rootFaceId:0,hinges:[],foldSegments:[],
    cutSegments:polygon.map((p,i)=>({x1:p.x,y1:p.y,x2:polygon[(i+1)%4].x,y2:polygon[(i+1)%4].y,type:'CUT'})),bounds,boxDimensionsMm:{length:100,width:100,depth:20}};
}

test('rectángulos cerrados en ambos sentidos, con clasificación y geometría originales conservadas',()=>{
  const original=model(),snapshot=JSON.stringify(original);
  for(const kind of ['cut','fold']){
    const result=VectorCAD.rectangle(original,{x:60,y:50},{x:20,y:30},kind);
    const lines=(kind==='fold'?result.foldSegments:result.cutSegments).slice(-4);
    assert.equal(lines.length,4);
    assert.equal(new Set(lines.map(s=>s.vectorGroup)).size,1);
    lines.forEach((s,i)=>{assert.equal(s.x2,lines[(i+1)%4].x1);assert.equal(s.y2,lines[(i+1)%4].y1);});
    assert.equal(lines[0].type,kind==='fold'?'FOLD':'CUT');
  }
  assert.equal(JSON.stringify(original),snapshot);
  assert.throws(()=>VectorCAD.rectangle(original,{x:0,y:0},{x:0,y:20}));
  assert.throws(()=>VectorCAD.rectangle(original,{x:0,y:0},{x:Infinity,y:20}));
});

test('paralelas horizontales, verticales y oblicuas conservan longitud y distancia perpendicular en ambos lados',()=>{
  for(const segment of [{x1:0,y1:0,x2:100,y2:0},{x1:10,y1:0,x2:10,y2:50},{x1:0,y1:0,x2:30,y2:40}]){
    const vx=segment.x2-segment.x1,vy=segment.y2-segment.y1,len=Math.hypot(vx,vy);
    for(const side of [-1,1]){
      const offset=VectorCAD.parallelOffset(segment,{x:segment.x1+vx/2-vy/len*12*side,y:segment.y1+vy/2+vx/len*12*side});
      assert.ok(Math.abs(offset.distance-side*12)<1e-9);
      assert.ok(Math.abs(offset.dx*vx+offset.dy*vy)<1e-9);
      assert.ok(Math.abs(Math.hypot(offset.segment.x2-offset.segment.x1,offset.segment.y2-offset.segment.y1)-len)<1e-9);
    }
  }
  assert.throws(()=>VectorCAD.parallelOffset({x1:0,y1:0,x2:0,y2:0},{x:1,y:2}));
});

function editor(){
  const elements=new Map(),listeners=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{id,tagName:'DIV',value:'',hidden:false,open:false,textContent:'',style:{},width:100,height:100,
      classList:{add(){},remove(){},toggle(){}},setAttribute(){},focus(){},select(){},showModal(){this.open=true;},close(){this.open=false;},
      getBoundingClientRect(){return {left:0,top:0,right:100,bottom:100,width:100,height:100};},setPointerCapture(){},
      addEventListener(type,fn){listeners.set(id+':'+type,fn);}});
    return elements.get(id);
  };
  const globalEvents=new Map();
  const context={DielineEngine,VectorCAD,UserLibrary:require('../library-models'),console,performance,TextEncoder,setTimeout,clearTimeout,
    window:{addEventListener(type,fn){if(!globalEvents.has(type))globalEvents.set(type,[]);globalEvents.get(type).push(fn);},localStorage:{getItem(){return null;}}},
    document:{getElementById:el,querySelectorAll(){return [];},activeElement:null},alert(message){throw Error(message);}};
  vm.createContext(context);
  const source=fs.readFileSync(require.resolve('../app.js'),'utf8').replace(/\}\)\(\);\s*$/,`
    rebuild3DMesh=()=>{};setMasterFold=()=>{};buildHingeSlidersUI=()=>{};render2FDieline=()=>{};
    get2DTransform=()=>({scale:1,toWorldX:x=>x,toWorldY:y=>y,toScreenX:x=>x,toScreenY:y=>y});
    globalThis.api={state,initVectorEditor,init2DCanvasInteractions,handleUndo,handleRedo};})();`);
  vm.runInContext(source,context);
  context.api.state.dieline=model();context.api.state.baseDieline=model();
  el('vector-kind').value='cut';
  context.api.initVectorEditor();context.api.init2DCanvasInteractions();
  const emit=(type,x,y,extra={})=>{
    const event={type,clientX:x,clientY:y,pointerId:1,button:0,currentTarget:el('canvas-2d'),target:el('canvas-2d'),preventDefault(){this.defaultPrevented=true;},...extra};
    if(type==='pointerdown')listeners.get('canvas-2d:'+type)(event);
    else for(const fn of globalEvents.get(type)||[])fn(event);
    return event;
  };
  return {...context.api,el,emit};
}

test('eventos reales: arrastrar rectángulo es una acción deshacible; clic abre X/Y, valida y permite cancelar',()=>{
  const ui=editor(),count=ui.state.dieline.cutSegments.length;
  ui.el('vector-tool-rectangle').onclick();
  ui.emit('pointerdown',20,20);ui.emit('pointermove',60,45);ui.emit('pointerup',60,45);
  assert.equal(ui.state.dieline.cutSegments.length,count+4);
  assert.equal(ui.el('rectangle-dialog').open,false);
  ui.handleUndo();assert.equal(ui.state.dieline.cutSegments.length,count);
  ui.handleRedo();assert.equal(ui.state.dieline.cutSegments.length,count+4);
  ui.emit('pointerdown',75,70);ui.emit('pointerup',75,70);
  assert.equal(ui.el('rectangle-dialog').open,true);
  ui.el('rectangle-x').value='0';ui.el('rectangle-y').value='10';
  ui.el('rectangle-form').onsubmit({preventDefault(){}});
  assert.equal(ui.el('rectangle-dialog').open,true);assert.equal(ui.state.dieline.cutSegments.length,count+4);
  ui.el('rectangle-x').value='12.5';ui.el('rectangle-y').value='6.25';
  ui.el('rectangle-form').onsubmit({preventDefault(){}});
  assert.equal(ui.el('rectangle-dialog').open,false);assert.equal(ui.state.dieline.cutSegments.length,count+8);
  const lines=ui.state.dieline.cutSegments.slice(-4);
  assert.equal(Math.abs(lines[0].x2-lines[0].x1),12.5);assert.equal(Math.abs(lines[1].y2-lines[1].y1),6.25);
  ui.emit('pointerdown',10,80);ui.emit('pointerup',10,80);ui.el('rectangle-cancel').onclick();
  assert.equal(ui.state.dieline.cutSegments.length,count+8);assert.equal(ui.el('rectangle-dialog').open,false);
});

test('paralelas: vista previa sin modificar el plano, soltar o segundo clic, repetición acumulada y entradas protegidas',()=>{
  const ui=editor(),count=ui.state.dieline.cutSegments.length;
  ui.el('vector-tool-parallel').onclick();
  ui.emit('pointerdown',50,0);ui.emit('pointerup',50,0);ui.emit('pointermove',50,12);
  assert.equal(ui.state.dieline.cutSegments.length,count);
  assert.match(ui.el('vector-tool-hint').textContent,/12.00 mm/);
  ui.emit('pointerdown',50,12);ui.emit('pointerup',50,12);
  assert.equal(ui.state.dieline.cutSegments.length,count+1);
  const key={key:'s',ctrlKey:true,shiftKey:true};
  assert.equal(ui.emit('keydown',0,0,key).defaultPrevented,true);
  ui.emit('keydown',0,0,key);
  assert.deepEqual(Array.from(ui.state.dieline.cutSegments.slice(-3),s=>s.y1),[12,24,36]);
  ui.emit('keydown',0,0,{...key,target:{tagName:'INPUT'}});
  assert.equal(ui.state.dieline.cutSegments.length,count+3);
  ui.handleUndo();assert.equal(ui.state.dieline.cutSegments.length,count+2);
  ui.emit('keydown',0,0,key);assert.equal(ui.state.dieline.cutSegments.length,count+2);
  ui.emit('pointerdown',50,0);ui.emit('pointermove',50,-10);ui.emit('pointerup',50,-10);
  assert.equal(ui.state.dieline.cutSegments.at(-1).y1,-10);
  ui.emit('pointerdown',50,0);ui.emit('pointerup',50,0);ui.emit('keydown',0,0,{key:'Escape'});
  ui.emit('pointermove',50,-30);ui.emit('pointerup',50,-30);
  assert.equal(ui.state.dieline.cutSegments.at(-1).y1,-10);
});
