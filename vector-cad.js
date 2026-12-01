(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.VectorCAD=factory();})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const EPS=1e-7, clone=v=>JSON.parse(JSON.stringify(v));
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const a=s=>({x:s.x1,y:s.y1}), b=s=>({x:s.x2,y:s.y2});
  const line=(p,q,extra={})=>({...extra,x1:p.x,y1:p.y,x2:q.x,y2:q.y});
  const list=(m,kind)=>kind==='fold'?m.foldSegments:m.cutSegments;
  const get=(m,ref)=>list(m,ref.kind)[ref.index];
  function normalize(model){
    const m=clone(model);
    for(const kind of ['cut','fold'])for(const s of list(m,kind)){delete s.color;s.type=kind==='cut'?'CUT':'FOLD';}
    m.cutSegmentsMm=m.cutSegments;m.foldSegmentsMm=m.foldSegments;return m;
  }
  function hit(model,p,tolerance){
    let best=tolerance,ref=null;
    for(const kind of ['cut','fold'])list(model,kind).forEach((s,index)=>{
      const dx=s.x2-s.x1,dy=s.y2-s.y1,t=Math.max(0,Math.min(1,((p.x-s.x1)*dx+(p.y-s.y1)*dy)/(dx*dx+dy*dy||1)));
      const d=Math.hypot(p.x-s.x1-t*dx,p.y-s.y1-t*dy);
      if(d<best){best=d;ref={type:'line',kind,index};}
    });return ref;
  }
  const samePt=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y)<0.1;
  const sameSeg=(s,t)=>(samePt(a(s),a(t))&&samePt(b(s),b(t)))||(samePt(a(s),b(t))&&samePt(b(s),a(t)));

  function guideLineDef(g){
    if(g.orientation==='h')return {p:{x:0,y:g.pos},v:{x:1,y:0}};
    if(g.orientation==='v')return {p:{x:g.pos,y:0},v:{x:0,y:1}};
    const rad=(Number(g.angleDeg)||0)*Math.PI/180;
    return {p:{x:Number(g.x)||0,y:Number(g.y)||0},v:{x:Math.cos(rad),y:-Math.sin(rad)}};
  }

  function snap(model,p,tolerance){
    let result=p,best=tolerance,snapType=null;
    const all=[...model.cutSegments,...model.foldSegments];
    // 1. Endpoints (highest priority: segment endpoints + Bézier anchor nodes)
    for(const s of all){
      for(const q of [a(s),b(s)]){
        const d=distance(p,q);
        if(d<best){best=d;result=q;snapType='endpoint';}
      }
    }
    const bezierPaths=Array.isArray(model.bezierPaths)?model.bezierPaths:[];
    for(const bp of bezierPaths){
      for(const n of (bp.nodes||[])){
        const d=distance(p,n);
        if(d<best){best=d;result={x:n.x,y:n.y};snapType='endpoint';}
      }
    }
    // 2. Midpoints (second priority, only when no endpoint is within tolerance)
    if(!snapType){
      let midBest=tolerance*0.85;
      for(const s of all){
        const mid={x:(s.x1+s.x2)/2,y:(s.y1+s.y2)/2};
        const d=distance(p,mid);
        if(d<midBest){midBest=d;best=d;result=mid;snapType='midpoint';}
      }
    }
    // 3. Guide intersections (any two non-parallel guides)
    const guides=Array.isArray(model.guides)?model.guides:[];
    if(!snapType&&guides.length>=2){
      for(let i=0;i<guides.length;i++){
        const d1=guideLineDef(guides[i]);
        for(let j=i+1;j<guides.length;j++){
          const d2=guideLineDef(guides[j]);
          const hitI=intersection(d1.p,d1.v,d2.p,d2.v);
          if(!hitI)continue;
          const q={x:d1.p.x+hitI.t*d1.v.x,y:d1.p.y+hitI.t*d1.v.y};
          const d=distance(p,q);
          if(d<best){best=d;result=q;snapType='endpoint';}
        }
      }
    }
    // 4. Edge perpendicular projection
    if(!snapType){
      for(const s of all){
        const dx=s.x2-s.x1,dy=s.y2-s.y1,lenSq=dx*dx+dy*dy;
        if(lenSq<1e-6)continue;
        const t=((p.x-s.x1)*dx+(p.y-s.y1)*dy)/lenSq;
        if(t>=0.02&&t<=0.98){
          const proj={x:s.x1+t*dx,y:s.y1+t*dy},d=distance(p,proj);
          if(d<best){best=d;result=proj;snapType='edge';}
        }
      }
    }
    // 5. Guide lines (horizontal, vertical, or angled)
    if(!snapType&&guides.length){
      for(const g of guides){
        const def=guideLineDef(g);
        const dx=p.x-def.p.x,dy=p.y-def.p.y;
        const dist=Math.abs(dx*def.v.y-dy*def.v.x);
        if(dist<best){
          best=dist;
          const t=dx*def.v.x+dy*def.v.y;
          result={x:def.p.x+t*def.v.x,y:def.p.y+t*def.v.y};
          snapType='edge';
        }
      }
    }
    return snapType ? {...result,snapped:true,snapType} : {...p,snapped:false};
  }

  function rectangle(model,p1,p2,kind='cut'){
    const minX=Math.min(p1.x,p2.x),maxX=Math.max(p1.x,p2.x);
    const minY=Math.min(p1.y,p2.y),maxY=Math.max(p1.y,p2.y);
    if(maxX-minX<0.1||maxY-minY<0.1)throw Error('El rectángulo debe medir al menos 0,1 mm de ancho y alto.');
    const m=normalize(model);
    const extra={type:kind==='fold'?'FOLD':'CUT',vectorCreated:true};
    const pts=[
      {x:minX,y:minY},
      {x:maxX,y:minY},
      {x:maxX,y:maxY},
      {x:minX,y:maxY}
    ];
    for(let i=0;i<4;i++){
      list(m,kind).push(line(pts[i],pts[(i+1)%4],extra));
    }
    return m;
  }

  function addGuide(model,orientation,posOrPoint,angleDeg=null){
    const m=normalize(model);
    if(!Array.isArray(m.guides))m.guides=[];
    const id='guide-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    if(orientation==='a'||(angleDeg!==null&&angleDeg!==undefined&&Number.isFinite(Number(angleDeg)))){
      const ang=Number(angleDeg);
      const pt=typeof posOrPoint==='object'&&posOrPoint?posOrPoint:{x:0,y:0};
      if(!Number.isFinite(ang)||!Number.isFinite(pt.x)||!Number.isFinite(pt.y))throw Error('Ángulo o punto de guía no válido.');
      m.guides.push({id,orientation:'a',x:+pt.x.toFixed(3),y:+pt.y.toFixed(3),angleDeg:+ang.toFixed(3)});
      return m;
    }
    const orient=orientation==='v'?'v':'h';
    const val=Number(posOrPoint);
    if(!Number.isFinite(val))throw Error('Posición de guía no válida.');
    m.guides.push({id,orientation:orient,pos:+val.toFixed(3)});
    return m;
  }

  function hitGuide(model,p,tolerance){
    const guides=Array.isArray(model?.guides)?model.guides:[];
    let best=tolerance,found=null;
    for(const g of guides){
      const def=guideLineDef(g);
      const d=Math.abs((p.x-def.p.x)*def.v.y-(p.y-def.p.y)*def.v.x);
      if(d<best){best=d;found={type:'guide',id:g.id,guide:g};}
    }
    return found;
  }

  function detectCircleGroup(model,kind,seg){
    if(!seg||!seg.vectorGroup||!/^circle-/i.test(String(seg.vectorGroup)))return null;
    const segs=(list(model,kind)||[]).filter(s=>s.vectorGroup===seg.vectorGroup);
    if(segs.length<8)return null;
    let sx=0,sy=0;
    for(const s of segs){sx+=s.x1;sy+=s.y1;}
    const cx=sx/segs.length,cy=sy/segs.length;
    const r=segs.reduce((sum,s)=>sum+Math.hypot(s.x1-cx,s.y1-cy),0)/segs.length;
    if(!(r>0.05))return null;
    return {cx,cy,radius:r,group:seg.vectorGroup};
  }

  function findNearestReference(model,p){
    let best=Infinity,found=null;
    for(const kind of ['cut','fold']){
      const segs=list(model,kind)||[];
      for(let index=0;index<segs.length;index++){
        const s=segs[index];
        const dx=s.x2-s.x1,dy=s.y2-s.y1,lenSq=dx*dx+dy*dy;
        if(lenSq<1e-8)continue;
        const t=Math.max(0,Math.min(1,((p.x-s.x1)*dx+(p.y-s.y1)*dy)/lenSq));
        const px=s.x1+t*dx,py=s.y1+t*dy;
        const d=Math.hypot(p.x-px,p.y-py);
        if(d<best){
          best=d;
          const circ=detectCircleGroup(model,kind,s);
          if(circ){
            found={
              type:'circle',kind,index,segment:s,
              cx:circ.cx,cy:circ.cy,radius:circ.radius,group:circ.group,
              dist:Math.abs(Math.hypot(p.x-circ.cx,p.y-circ.cy)-circ.radius)
            };
          }else{
            const len=Math.sqrt(lenSq);
            found={
              type:'segment',kind,index,segment:s,
              p0:{x:s.x1,y:s.y1},
              v:{x:dx/len,y:dy/len},
              dist:d
            };
          }
        }
      }
    }
    const guides=Array.isArray(model?.guides)?model.guides:[];
    for(const g of guides){
      const def=guideLineDef(g);
      const d=Math.abs((p.x-def.p.x)*def.v.y-(p.y-def.p.y)*def.v.x);
      if(d<best){
        best=d;
        found={
          type:'guide',id:g.id,guide:g,
          p0:def.p,
          v:def.v,
          dist:d
        };
      }
    }
    return found;
  }

  function parallelDistanceToPoint(ref,pt){
    if(!ref||!pt)return 0;
    if(ref.type==='circle'){
      return Math.abs(Math.hypot(pt.x-ref.cx,pt.y-ref.cy)-ref.radius);
    }
    const nx=-ref.v.y,ny=ref.v.x;
    return Math.abs((pt.x-ref.p0.x)*nx+(pt.y-ref.p0.y)*ny);
  }

  function parallelEntityPreview(ref,targetPoint,dist){
    const dVal=Number(dist);
    if(!ref||!Number.isFinite(dVal)||dVal<=0)throw Error('Indica una distancia positiva en milímetros.');
    if(ref.type==='circle'){
      const dCenter=Math.hypot(targetPoint.x-ref.cx,targetPoint.y-ref.cy);
      const side=dCenter>=ref.radius?1:-1;
      const newRadius=ref.radius+side*dVal;
      if(newRadius<0.1)throw Error('El radio resultante del círculo paralelo debe ser mayor que 0,1 mm.');
      return {type:'circle',cx:ref.cx,cy:ref.cy,radius:newRadius,kind:ref.kind||'cut',dist:dVal,side};
    }
    const nx=-ref.v.y,ny=ref.v.x;
    const signed=(targetPoint.x-ref.p0.x)*nx+(targetPoint.y-ref.p0.y)*ny;
    const side=signed>=0?1:-1;
    if(ref.type==='segment'&&ref.segment){
      const s=ref.segment;
      const ox=nx*side*dVal,oy=ny*side*dVal;
      return {
        type:'segment',kind:ref.kind||'cut',dist:dVal,side,
        p1:{x:s.x1+ox,y:s.y1+oy},
        p2:{x:s.x2+ox,y:s.y2+oy}
      };
    }
    const pOffset={x:ref.p0.x+nx*side*dVal,y:ref.p0.y+ny*side*dVal};
    if(Math.abs(ref.v.y)<1e-6){
      return {type:'guide',orientation:'h',pos:+pOffset.y.toFixed(3),pOffset,v:ref.v,dist:dVal,side};
    }
    if(Math.abs(ref.v.x)<1e-6){
      return {type:'guide',orientation:'v',pos:+pOffset.x.toFixed(3),pOffset,v:ref.v,dist:dVal,side};
    }
    const angleDeg=+(Math.atan2(-ref.v.y,ref.v.x)*180/Math.PI).toFixed(3);
    return {type:'guide',orientation:'a',x:+pOffset.x.toFixed(3),y:+pOffset.y.toFixed(3),angleDeg,pOffset,v:ref.v,dist:dVal,side};
  }

  function addParallelEntity(model,ref,targetPoint,dist){
    const spec=parallelEntityPreview(ref,targetPoint,dist);
    if(spec.type==='circle'){
      return {model:circle(model,{x:spec.cx,y:spec.cy},spec.radius,spec.kind),entityType:'circle',dist:spec.dist};
    }
    if(spec.type==='segment'){
      return {model:addLine(model,spec.p1,spec.p2,spec.kind),entityType:'segment',dist:spec.dist};
    }
    const next=spec.orientation==='h'
      ? addGuide(model,'h',spec.pos)
      : (spec.orientation==='v'?addGuide(model,'v',spec.pos):addGuide(model,'a',{x:spec.x,y:spec.y},spec.angleDeg));
    return {model:next,entityType:'guide',dist:spec.dist};
  }

  function parallelGuideParams(ref,clickPoint,dist){
    return parallelEntityPreview(ref,clickPoint,dist);
  }

  function addParallelGuide(model,ref,clickPoint,dist){
    return addParallelEntity(model,ref,clickPoint,dist).model;
  }

  function evalCubicBezier(p0,p1,p2,p3,t){
    const u=1-t,tt=t*t,uu=u*u,uuu=uu*u,ttt=tt*t;
    return {
      x:uuu*p0.x+3*uu*t*p1.x+3*u*tt*p2.x+ttt*p3.x,
      y:uuu*p0.y+3*uu*t*p1.y+3*u*tt*p2.y+ttt*p3.y
    };
  }

  function sampleBezierPathPoints(path,stepsPerCurve=24){
    const nodes=Array.isArray(path?.nodes)?path.nodes:[];
    if(nodes.length<2)return [];
    const segCount=path.closed?nodes.length:nodes.length-1;
    const pts=[];
    for(let i=0;i<segCount;i++){
      const n0=nodes[i],n1=nodes[(i+1)%nodes.length];
      const hasHandles=Boolean(n0.handleOut||n1.handleIn);
      if(!hasHandles){
        if(pts.length===0)pts.push({x:n0.x,y:n0.y});
        pts.push({x:n1.x,y:n1.y});
      }else{
        const c1=n0.handleOut||{x:n0.x,y:n0.y};
        const c2=n1.handleIn||{x:n1.x,y:n1.y};
        const steps=Math.max(8,stepsPerCurve);
        for(let k=(pts.length===0?0:1);k<=steps;k++){
          pts.push(evalCubicBezier(n0,c1,c2,n1,k/steps));
        }
      }
    }
    return pts;
  }

  function upsertBezierPath(model,path){
    const m=normalize(model);
    if(!Array.isArray(m.bezierPaths))m.bezierPaths=[];
    const id=path.id||('pen-'+Date.now()+'-'+Math.random().toString(36).slice(2));
    const kind=path.kind==='fold'?'fold':'cut';
    const cleanPath={
      id,
      kind,
      closed:Boolean(path.closed),
      nodes:(path.nodes||[]).map(n=>({
        x:+Number(n.x).toFixed(3),
        y:+Number(n.y).toFixed(3),
        handleIn:n.handleIn?{x:+Number(n.handleIn.x).toFixed(3),y:+Number(n.handleIn.y).toFixed(3)}:null,
        handleOut:n.handleOut?{x:+Number(n.handleOut.x).toFixed(3),y:+Number(n.handleOut.y).toFixed(3)}:null
      }))
    };
    const idx=m.bezierPaths.findIndex(p=>p.id===id);
    if(idx>=0)m.bezierPaths[idx]=cleanPath;
    else m.bezierPaths.push(cleanPath);

    // Replace existing tessellated segments for this bezier path
    m.cutSegments=m.cutSegments.filter(s=>s.vectorGroup!==id);
    m.foldSegments=m.foldSegments.filter(s=>s.vectorGroup!==id);
    const pts=sampleBezierPathPoints(cleanPath,24);
    const targetList=list(m,kind);
    const extra={type:kind==='fold'?'FOLD':'CUT',vectorGroup:id,vectorCreated:true};
    for(let i=0;i<pts.length-1;i++){
      if(distance(pts[i],pts[i+1])>=0.02){
        targetList.push(line(pts[i],pts[i+1],extra));
      }
    }
    return {model:m,path:cleanPath};
  }

  function hitBezierControl(model,p,tolerance){
    const paths=Array.isArray(model?.bezierPaths)?model.bezierPaths:[];
    let best=tolerance,found=null;
    // 1. Handles first (higher priority when overlapping near anchor)
    for(const path of paths){
      for(let i=0;i<(path.nodes||[]).length;i++){
        const n=path.nodes[i];
        if(n.handleIn){
          const d=distance(p,n.handleIn);
          if(d<best){best=d;found={pathId:path.id,nodeIndex:i,part:'handleIn'};}
        }
        if(n.handleOut){
          const d=distance(p,n.handleOut);
          if(d<best){best=d;found={pathId:path.id,nodeIndex:i,part:'handleOut'};}
        }
      }
    }
    if(found)return found;
    // 2. Anchor nodes
    for(const path of paths){
      for(let i=0;i<(path.nodes||[]).length;i++){
        const n=path.nodes[i];
        const d=distance(p,n);
        if(d<best){best=d;found={pathId:path.id,nodeIndex:i,part:'anchor'};}
      }
    }
    return found;
  }

  function getReferenceSegments(model,ref){
    if(!model||!ref||ref.type==='guide')return [];
    const segs=list(model,ref.kind||'cut')||[];
    if(ref.type==='circle'&&ref.group){
      return segs.filter(s=>s.vectorGroup===ref.group);
    }
    const s=segs[ref.index];
    if(!s)return [];
    if(s.vectorGroup){
      return segs.filter(t=>t.vectorGroup===s.vectorGroup);
    }
    return [s];
  }

  function moveReference(model,ref,dx,dy){
    if(!ref)throw Error('No hay ningún vector seleccionado para mover.');
    if(!Number.isFinite(dx)||!Number.isFinite(dy))throw Error('Desplazamiento no válido.');
    const m=normalize(model);
    if(ref.type==='guide'){
      const g=(m.guides||[]).find(item=>item.id===ref.id);
      if(!g)throw Error('No se encontró la guía a mover.');
      if(g.orientation==='h')g.pos=+(g.pos+dy).toFixed(3);
      else if(g.orientation==='v')g.pos=+(g.pos+dx).toFixed(3);
      else{g.x=+(g.x+dx).toFixed(3);g.y=+(g.y+dy).toFixed(3);}
      return {model:m,entityType:'guide'};
    }
    const segs=list(m,ref.kind||'cut')||[];
    const group=(ref.type==='circle'&&ref.group)||segs[ref.index]?.vectorGroup||null;
    if(group){
      for(const kind of ['cut','fold']){
        for(const s of (list(m,kind)||[])){
          if(s.vectorGroup===group){
            s.x1+=dx;s.y1+=dy;s.x2+=dx;s.y2+=dy;
          }
        }
      }
      if(Array.isArray(m.bezierPaths)){
        const bp=m.bezierPaths.find(p=>p.id===group);
        if(bp&&Array.isArray(bp.nodes)){
          for(const n of bp.nodes){
            n.x=+(n.x+dx).toFixed(3);n.y=+(n.y+dy).toFixed(3);
            if(n.handleIn){n.handleIn.x=+(n.handleIn.x+dx).toFixed(3);n.handleIn.y=+(n.handleIn.y+dy).toFixed(3);}
            if(n.handleOut){n.handleOut.x=+(n.handleOut.x+dx).toFixed(3);n.handleOut.y=+(n.handleOut.y+dy).toFixed(3);}
          }
        }
      }
      return {model:m,entityType:ref.type==='circle'?'circle':'group'};
    }
    const s=segs[ref.index];
    if(!s)throw Error('No se encontró el trazo a mover.');
    s.x1+=dx;s.y1+=dy;s.x2+=dx;s.y2+=dy;
    return {model:m,entityType:'segment'};
  }

  function moveSegmentEndpoint(model,ref,endKey,newPt){
    if(!ref||ref.type==='guide')throw Error('Selecciona una línea para mover su extremo.');
    if(!newPt||!Number.isFinite(newPt.x)||!Number.isFinite(newPt.y))throw Error('Punto destino no válido.');
    const m=normalize(model);
    const segs=list(m,ref.kind||'cut')||[];
    const s=segs[ref.index];
    if(!s)throw Error('No se encontró el trazo.');
    const fixed=endKey==='a'?{x:s.x2,y:s.y2}:{x:s.x1,y:s.y1};
    if(distance(fixed,newPt)<0.05)throw Error('El trazo debe medir al menos 0,05 mm.');
    if(endKey==='a'){s.x1=newPt.x;s.y1=newPt.y;}
    else{s.x2=newPt.x;s.y2=newPt.y;}
    delete s.vectorGroup;
    return {model:m,entityType:'segment'};
  }

  function copyReference(model,ref,dx,dy){
    if(!ref)throw Error('No hay ningún vector seleccionado para copiar.');
    if(!Number.isFinite(dx)||!Number.isFinite(dy))throw Error('Desplazamiento no válido.');
    const m=normalize(model);
    if(ref.type==='guide'){
      const g=(m.guides||[]).find(item=>item.id===ref.id);
      if(!g)throw Error('No se encontró la guía a copiar.');
      if(g.orientation==='h')return {model:addGuide(m,'h',g.pos+dy),entityType:'guide'};
      if(g.orientation==='v')return {model:addGuide(m,'v',g.pos+dx),entityType:'guide'};
      return {model:addGuide(m,'a',{x:g.x+dx,y:g.y+dy},g.angleDeg),entityType:'guide'};
    }
    const segs=list(m,ref.kind||'cut')||[];
    const origGroup=(ref.type==='circle'&&ref.group)||segs[ref.index]?.vectorGroup||null;
    const newGroup=(origGroup&&origGroup.startsWith('circle-')?'circle-':origGroup&&origGroup.startsWith('pen-')?'pen-':'copy-')+Date.now()+'-'+Math.random().toString(36).slice(2);
    if(origGroup){
      for(const kind of ['cut','fold']){
        const src=(list(m,kind)||[]).filter(s=>s.vectorGroup===origGroup);
        for(const s of src){
          list(m,kind).push(line({x:s.x1+dx,y:s.y1+dy},{x:s.x2+dx,y:s.y2+dy},{type:kind==='fold'?'FOLD':'CUT',vectorGroup:newGroup,vectorCreated:true}));
        }
      }
      if(Array.isArray(m.bezierPaths)){
        const bp=m.bezierPaths.find(p=>p.id===origGroup);
        if(bp&&Array.isArray(bp.nodes)){
          m.bezierPaths.push({
            id:newGroup,
            kind:bp.kind,
            closed:Boolean(bp.closed),
            nodes:bp.nodes.map(n=>({
              x:+(n.x+dx).toFixed(3),
              y:+(n.y+dy).toFixed(3),
              handleIn:n.handleIn?{x:+(n.handleIn.x+dx).toFixed(3),y:+(n.handleIn.y+dy).toFixed(3)}:null,
              handleOut:n.handleOut?{x:+(n.handleOut.x+dx).toFixed(3),y:+(n.handleOut.y+dy).toFixed(3)}:null
            }))
          });
        }
      }
      return {model:m,entityType:ref.type==='circle'?'circle':'group'};
    }
    const s=segs[ref.index];
    if(!s)throw Error('No se encontró el trazo a copiar.');
    list(m,ref.kind||'cut').push(line({x:s.x1+dx,y:s.y1+dy},{x:s.x2+dx,y:s.y2+dy},{type:ref.kind==='fold'?'FOLD':'CUT',vectorCreated:true}));
    return {model:m,entityType:'segment'};
  }

  function eraseSegmentSpan(model,p){
    const ref=findNearestReference(model,p);
    if(!ref)throw Error('No hay ningún vector o guía cerca para borrar.');
    if(ref.type==='guide'){
      return {model:deleteGuide(model,ref.id),entityType:'guide',partial:false};
    }
    const m=normalize(model);
    const kind=ref.kind||'cut';
    const segList=list(m,kind);
    const s=segList[ref.index];
    if(!s)throw Error('No se encontró el trazo más cercano.');
    const v={x:s.x2-s.x1,y:s.y2-s.y1};
    const lenSq=v.x*v.x+v.y*v.y;
    const len=Math.sqrt(lenSq);
    if(len<1e-6){
      segList.splice(ref.index,1);
      return {model:m,entityType:'segment',partial:false};
    }
    // Recoger todas las intersecciones interiores t en (0, 1) con otros segmentos y guías
    const cuts=[];
    const tTol=Math.min(0.05,0.2/len);
    for(const otherKind of ['cut','fold']){
      const others=list(m,otherKind)||[];
      for(let i=0;i<others.length;i++){
        if(otherKind===kind&&i===ref.index)continue;
        const o=others[i];
        const w={x:o.x2-o.x1,y:o.y2-o.y1};
        const hitI=intersection(a(s),v,a(o),w);
        if(hitI&&hitI.t>tTol&&hitI.t<1-tTol&&hitI.u>=-1e-4&&hitI.u<=1+1e-4){
          cuts.push(hitI.t);
        }
      }
    }
    for(const g of (m.guides||[])){
      const def=guideLineDef(g);
      const hitI=intersection(a(s),v,def.p,def.v);
      if(hitI&&hitI.t>tTol&&hitI.t<1-tTol){
        cuts.push(hitI.t);
      }
    }
    // Deduplicar y ordenar cortes
    cuts.sort((x,y)=>x-y);
    const uniq=[];
    for(const t of cuts){
      if(!uniq.length||t-uniq[uniq.length-1]>1e-4)uniq.push(t);
    }
    // Si no atraviesa otros vectores, borrar el vector completo
    if(uniq.length===0){
      segList.splice(ref.index,1);
      return {model:m,entityType:'segment',partial:false};
    }
    // Proyectar cursor sobre s para determinar qué tramo [tStart, tEnd] borrar
    const tClick=Math.max(0,Math.min(1,((p.x-s.x1)*v.x+(p.y-s.y1)*v.y)/lenSq));
    const stops=[0,...uniq,1];
    let tStart=0,tEnd=1;
    for(let i=0;i<stops.length-1;i++){
      if(tClick>=stops[i]-1e-6&&tClick<=stops[i+1]+1e-6){
        tStart=stops[i];
        tEnd=stops[i+1];
        break;
      }
    }
    segList.splice(ref.index,1);
    const extra={type:kind==='fold'?'FOLD':'CUT',vectorCreated:true};
    if(tStart*len>=0.05){
      segList.push(line(
        {x:s.x1,y:s.y1},
        {x:s.x1+tStart*v.x,y:s.y1+tStart*v.y},
        extra
      ));
    }
    if((1-tEnd)*len>=0.05){
      segList.push(line(
        {x:s.x1+tEnd*v.x,y:s.y1+tEnd*v.y},
        {x:s.x2,y:s.y2},
        extra
      ));
    }
    return {model:m,entityType:'segment',partial:true};
  }

  function selectConnectedChain(model,startRef,tolerance=0.5){
    if(!model||!startRef||startRef.type==='guide')return {items:[],box:null};
    const all=[];
    for(const kind of ['cut','fold']){
      (list(model,kind)||[]).forEach((s,index)=>all.push({s,kind,index}));
    }
    const startIdx=all.findIndex(item=>item.kind===(startRef.kind||'cut')&&item.index===startRef.index);
    if(startIdx<0)return {items:[],box:null};
    const tol=Math.max(0.05,Number(tolerance)||0.5);
    const ptsTouch=(x1,y1,x2,y2)=>Math.hypot(x1-x2,y1-y2)<=tol;
    const connected=(u,v)=>{
      if(u.s.vectorGroup&&v.s.vectorGroup&&u.s.vectorGroup===v.s.vectorGroup)return true;
      return ptsTouch(u.s.x1,u.s.y1,v.s.x1,v.s.y1)
        || ptsTouch(u.s.x1,u.s.y1,v.s.x2,v.s.y2)
        || ptsTouch(u.s.x2,u.s.y2,v.s.x1,v.s.y1)
        || ptsTouch(u.s.x2,u.s.y2,v.s.x2,v.s.y2);
    };
    const visited=new Set([startIdx]);
    const queue=[startIdx];
    while(queue.length){
      const cur=queue.shift();
      const curItem=all[cur];
      for(let i=0;i<all.length;i++){
        if(visited.has(i))continue;
        if(connected(curItem,all[i])){
          visited.add(i);
          queue.push(i);
        }
      }
    }
    const items=[...visited].map(i=>all[i]);
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const {s} of items){
      minX=Math.min(minX,s.x1,s.x2);maxX=Math.max(maxX,s.x1,s.x2);
      minY=Math.min(minY,s.y1,s.y2);maxY=Math.max(maxY,s.y1,s.y2);
    }
    return {items,box:items.length?{minX,maxX,minY,maxY}:null};
  }

  function selectShortestConnectedPath(model,startRef,endRef,tolerance=0.5){
    if(!model||!startRef||!endRef||startRef.type==='guide'||endRef.type==='guide')return {items:[],box:null};
    const all=[];
    for(const kind of ['cut','fold']){
      (list(model,kind)||[]).forEach((s,index)=>all.push({s,kind,index}));
    }
    const startIdx=all.findIndex(item=>item.kind===(startRef.kind||'cut')&&item.index===startRef.index);
    const endIdx=all.findIndex(item=>item.kind===(endRef.kind||'cut')&&item.index===endRef.index);
    if(startIdx<0||endIdx<0)return {items:[],box:null};
    if(startIdx===endIdx)return selectConnectedChain(model,startRef,tolerance);

    const tol=Math.max(0.05,Number(tolerance)||0.5);
    const ptsTouch=(x1,y1,x2,y2)=>Math.hypot(x1-x2,y1-y2)<=tol;
    const connected=(u,v)=>{
      return ptsTouch(u.s.x1,u.s.y1,v.s.x1,v.s.y1)
        || ptsTouch(u.s.x1,u.s.y1,v.s.x2,v.s.y2)
        || ptsTouch(u.s.x2,u.s.y2,v.s.x1,v.s.y1)
        || ptsTouch(u.s.x2,u.s.y2,v.s.x2,v.s.y2);
    };

    const parent=new Map([[startIdx,-1]]);
    const queue=[startIdx];
    let found=false;
    while(queue.length){
      const cur=queue.shift();
      if(cur===endIdx){found=true;break;}
      for(let i=0;i<all.length;i++){
        if(parent.has(i))continue;
        if(connected(all[cur],all[i])){
          parent.set(i,cur);
          queue.push(i);
        }
      }
    }

    let indices;
    if(found){
      indices=[];
      let cur=endIdx;
      while(cur!==-1){
        indices.push(cur);
        cur=parent.get(cur);
      }
      indices.reverse();
    }else{
      indices=[startIdx,endIdx];
    }

    const items=indices.map(i=>all[i]);
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const {s} of items){
      minX=Math.min(minX,s.x1,s.x2);maxX=Math.max(maxX,s.x1,s.x2);
      minY=Math.min(minY,s.y1,s.y2);maxY=Math.max(maxY,s.y1,s.y2);
    }
    return {items,box:items.length?{minX,maxX,minY,maxY}:null,connected:found};
  }

  function groupSegments(model,selectedItems){
    if(!Array.isArray(selectedItems)||selectedItems.length<2)throw Error('Selecciona al menos 2 trazos para agrupar.');
    const m=normalize(model);
    const groupId='group-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    for(const item of selectedItems){
      const s=list(m,item.kind||'cut')?.[item.index];
      if(s)s.vectorGroup=groupId;
    }
    return {model:m,groupId};
  }

  function ungroupSegments(model,selectedItems){
    if(!Array.isArray(selectedItems)||!selectedItems.length)throw Error('Selecciona un grupo para desagrupar.');
    const m=normalize(model);
    const groups=new Set();
    for(const item of selectedItems){
      const s=list(m,item.kind||'cut')?.[item.index];
      if(s?.vectorGroup)groups.add(s.vectorGroup);
    }
    if(!groups.size)throw Error('Los trazos seleccionados no pertenecen a ningún grupo.');
    for(const kind of ['cut','fold']){
      for(const s of (list(m,kind)||[])){
        if(s.vectorGroup&&groups.has(s.vectorGroup))delete s.vectorGroup;
      }
    }
    return {model:m,ungroupedCount:groups.size};
  }

  function reclassifyColorTargets(m, targetSet, targetKind) {
    const srcKind = targetKind === 'fold' ? 'cut' : 'fold';
    const srcList = list(m, srcKind) || [];
    const dstList = list(m, targetKind) || [];
    const keepSrc = [];
    for (const s of srcList) {
      if (targetSet.has(s)) {
        delete s.strokeColor;
        s.type = targetKind === 'fold' ? 'FOLD' : 'CUT';
        dstList.push(s);
      } else {
        keepSrc.push(s);
      }
    }
    if (srcKind === 'cut') m.cutSegments = keepSrc;
    else m.foldSegments = keepSrc;
    for (const s of dstList) {
      if (targetSet.has(s)) {
        delete s.strokeColor;
        s.type = targetKind === 'fold' ? 'FOLD' : 'CUT';
      }
    }
    m.cutSegmentsMm = m.cutSegments;
    m.foldSegmentsMm = m.foldSegments;
  }

  function setStrokeColor(model,ref,color){
    if(!ref||ref.type==='guide')throw Error('Haz clic sobre un trazo para cambiarle el color.');
    const m=normalize(model);
    const segs=list(m,ref.kind||'cut')||[];
    const target=segs[ref.index];
    if(!target)throw Error('No se encontró el trazo.');
    const group=target.vectorGroup||null;
    const targets=new Set();
    if(group){
      for(const kind of ['cut','fold']){
        for(const s of (list(m,kind)||[])){
          if(s.vectorGroup===group)targets.add(s);
        }
      }
    }else{
      targets.add(target);
    }
    const norm=String(color||'').trim().toLowerCase();
    if(norm==='#e5007d'||norm==='#009ee3'){
      reclassifyColorTargets(m,targets,norm==='#e5007d'?'fold':'cut');
      return m;
    }
    for(const s of targets){
      if(color)s.strokeColor=color;
      else delete s.strokeColor;
    }
    return m;
  }

  function setSegmentsColor(model,selectedItems,color){
    if(!Array.isArray(selectedItems)||!selectedItems.length)throw Error('Selecciona al menos un trazo.');
    const m=normalize(model);
    const groups=new Set();
    const targets=new Set();
    for(const item of selectedItems){
      const s=list(m,item.kind||'cut')?.[item.index];
      if(!s)continue;
      if(s.vectorGroup)groups.add(s.vectorGroup);
      targets.add(s);
    }
    if(groups.size){
      for(const kind of ['cut','fold']){
        for(const s of (list(m,kind)||[])){
          if(s.vectorGroup&&groups.has(s.vectorGroup))targets.add(s);
        }
      }
    }
    const norm=String(color||'').trim().toLowerCase();
    if(norm==='#e5007d'||norm==='#009ee3'){
      reclassifyColorTargets(m,targets,norm==='#e5007d'?'fold':'cut');
      return m;
    }
    for(const s of targets){
      if(color)s.strokeColor=color;
      else delete s.strokeColor;
    }
    return m;
  }

  function clearStrokeColors(model){
    const m=normalize(model);
    for(const kind of ['cut','fold']){
      for(const s of (list(m,kind)||[]))delete s.strokeColor;
    }
    return m;
  }

  function mirrorSegments(model,selectedItems,axisRef,opts={}){
    if(!axisRef||!axisRef.v||!axisRef.p0)throw Error('Selecciona una línea o guía como eje de espejo.');
    const isCopy=opts.isCopy!==false;
    const copies=Math.max(1,Math.min(50,Math.round(Number(opts.copies)||1)));
    const m=normalize(model);
    // Determinar los trazos a espejar: selección actual o todos excepto el eje si era un segmento
    let items=Array.isArray(selectedItems)&&selectedItems.length?selectedItems:null;
    if(!items){
      items=[];
      for(const kind of ['cut','fold']){
        (list(m,kind)||[]).forEach((s,index)=>{
          if(axisRef.type==='segment'&&axisRef.kind===kind&&axisRef.index===index)return;
          items.push({s,kind,index});
        });
      }
    }
    if(!items.length)throw Error('No hay trazos seleccionados para espejar.');

    const p0=axisRef.p0;
    const nx=-axisRef.v.y,ny=axisRef.v.x;
    const reflectPt=(pt)=>{
      const d=(pt.x-p0.x)*nx+(pt.y-p0.y)*ny;
      return {x:pt.x-2*d*nx,y:pt.y-2*d*ny};
    };

    if(!isCopy&&copies===1){
      for(const item of items){
        const s=list(m,item.kind||'cut')?.[item.index];
        if(!s)continue;
        const r1=reflectPt({x:s.x1,y:s.y1});
        const r2=reflectPt({x:s.x2,y:s.y2});
        s.x1=r1.x;s.y1=r1.y;s.x2=r2.x;s.y2=r2.y;
      }
      return m;
    }

    // Calcular amplitud respecto al eje para array espejo cuando copies > 1
    let sumD=0,countPts=0,maxAbsD=0;
    for(const item of items){
      const s=list(m,item.kind||'cut')?.[item.index];
      if(!s)continue;
      const d1=(s.x1-p0.x)*nx+(s.y1-p0.y)*ny;
      const d2=(s.x2-p0.x)*nx+(s.y2-p0.y)*ny;
      sumD+=d1+d2;countPts+=2;
      maxAbsD=Math.max(maxAbsD,Math.abs(d1),Math.abs(d2));
    }
    const meanD=countPts?sumD/countPts:1;
    const mirrorDir=meanD>=0?-1:1;
    const stepOffset=Math.max(1,2*maxAbsD);

    // Capturar originales antes de añadir copias
    const originals=items.map(item=>({kind:item.kind||'cut',seg:{...(list(m,item.kind||'cut')?.[item.index])}})).filter(o=>Number.isFinite(o.seg.x1));
    for(let k=1;k<=copies;k++){
      const groupId='mirror-'+Date.now()+'-'+k+'-'+Math.random().toString(36).slice(2);
      const isOdd=(k%2)===1;
      const shiftMult=isOdd?((k-1)/2):(k/2);
      const shiftX=nx*mirrorDir*stepOffset*shiftMult;
      const shiftY=ny*mirrorDir*stepOffset*shiftMult;
      for(const {kind,seg} of originals){
        let p1={x:seg.x1,y:seg.y1},p2={x:seg.x2,y:seg.y2};
        if(isOdd){
          p1=reflectPt(p1);
          p2=reflectPt(p2);
        }
        const extra={type:kind==='fold'?'FOLD':'CUT',vectorGroup:groupId,vectorCreated:true};
        if(seg.strokeColor)extra.strokeColor=seg.strokeColor;
        list(m,kind).push(line({x:p1.x+shiftX,y:p1.y+shiftY},{x:p2.x+shiftX,y:p2.y+shiftY},extra));
      }
    }
    return m;
  }

  function rotateArraySegments(model,selectedItems,center,angleDeg,copies=1){
    if(!center||!Number.isFinite(center.x)||!Number.isFinite(center.y))throw Error('Indica un centro de giro válido.');
    const deg=Number(angleDeg);
    if(!Number.isFinite(deg)||Math.abs(deg)<1e-6)throw Error('Indica un ángulo de giro distinto de 0°.');
    const count=Math.max(1,Math.min(360,Math.round(Number(copies)||1)));
    const m=normalize(model);
    let items=Array.isArray(selectedItems)&&selectedItems.length?selectedItems:null;
    if(!items){
      items=[];
      for(const kind of ['cut','fold']){
        (list(m,kind)||[]).forEach((s,index)=>items.push({s,kind,index}));
      }
    }else{
      // Expandir grupos completos si algún trazo pertenece a un grupo
      const groups=new Set();
      const keySet=new Set();
      const expanded=[];
      const addIt=(kind,index)=>{
        const k=`${kind}:${index}`;
        if(keySet.has(k))return;
        const s=list(m,kind)?.[index];
        if(!s)return;
        keySet.add(k);
        expanded.push({s,kind,index});
        if(s.vectorGroup)groups.add(s.vectorGroup);
      };
      for(const it of items)addIt(it.kind||'cut',it.index);
      if(groups.size){
        for(const kind of ['cut','fold']){
          (list(m,kind)||[]).forEach((s,index)=>{
            if(s.vectorGroup&&groups.has(s.vectorGroup))addIt(kind,index);
          });
        }
      }
      items=expanded;
    }
    if(!items.length)throw Error('No hay trazos seleccionados para girar y copiar.');

    const originals=items.map(it=>({kind:it.kind||'cut',seg:{...(list(m,it.kind||'cut')?.[it.index])}})).filter(o=>Number.isFinite(o.seg.x1));
    const cx=center.x,cy=center.y;
    for(let k=1;k<=count;k++){
      const rad=-(deg*k)*Math.PI/180;
      const cos=Math.cos(rad),sin=Math.sin(rad);
      const rotPt=(pt)=>{
        const dx=pt.x-cx,dy=pt.y-cy;
        return {x:cx+dx*cos-dy*sin,y:cy+dx*sin+dy*cos};
      };
      const groupId='array-'+Date.now()+'-'+k+'-'+Math.random().toString(36).slice(2);
      for(const {kind,seg} of originals){
        const r1=rotPt({x:seg.x1,y:seg.y1});
        const r2=rotPt({x:seg.x2,y:seg.y2});
        const extra={type:kind==='fold'?'FOLD':'CUT',vectorGroup:groupId,vectorCreated:true};
        if(seg.strokeColor)extra.strokeColor=seg.strokeColor;
        list(m,kind).push(line(r1,r2,extra));
      }
    }
    return m;
  }

  function deleteGuide(model,id){
    const m=normalize(model);
    m.guides=(Array.isArray(m.guides)?m.guides:[]).filter(g=>g.id!==id);
    return m;
  }

  function clearGuides(model){
    const m=normalize(model);
    m.guides=[];
    return m;
  }

  function handle(model,center,width,height,radius,kind='cut'){
    if(!(width>2&&height>2))throw Error('El ancho y alto del asa deben ser mayores a 2 mm.');
    const m=normalize(model);
    const r=Math.max(0,Math.min(Number(radius)||0,width/2,height/2));
    const steps=8,pts=[];
    if(r<0.1){
      pts.push({x:center.x-width/2,y:center.y-height/2});
      pts.push({x:center.x+width/2,y:center.y-height/2});
      pts.push({x:center.x+width/2,y:center.y+height/2});
      pts.push({x:center.x-width/2,y:center.y+height/2});
    }else{
      const corners=[
        {cx:center.x+width/2-r,cy:center.y+height/2-r,a1:0,a2:Math.PI/2},
        {cx:center.x-width/2+r,cy:center.y+height/2-r,a1:Math.PI/2,a2:Math.PI},
        {cx:center.x-width/2+r,cy:center.y-height/2+r,a1:Math.PI,a2:Math.PI*1.5},
        {cx:center.x+width/2-r,cy:center.y-height/2+r,a1:Math.PI*1.5,a2:Math.PI*2}
      ];
      for(const c of corners){
        for(let i=0;i<steps;i++){
          const ang=c.a1+(c.a2-c.a1)*(i/steps);
          pts.push({x:c.cx+Math.cos(ang)*r,y:c.cy+Math.sin(ang)*r});
        }
      }
    }
    const group='handle-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    const listSegments=kind==='fold'?m.foldSegments:m.cutSegments;
    for(let i=0;i<pts.length;i++){
      const p1=pts[i],p2=pts[(i+1)%pts.length];
      listSegments.push({x1:p1.x,y1:p1.y,x2:p2.x,y2:p2.y,type:kind==='fold'?'FOLD':'CUT',vectorGroup:group,vectorCreated:true});
    }
    return m;
  }

  function findHoleSegments(model,holePoly){
    return model.cutSegments.filter(s=>holePoly.some(p=>samePt(p,a(s)))&&holePoly.some(p=>samePt(p,b(s))));
  }

  function moveHole(model,holePoly,dx,dy){
    const m=normalize(model);
    const segs=findHoleSegments(m,holePoly);
    if(!segs.length)throw Error('No se encontraron trazos editables para este agujero.');
    for(const s of segs){
      s.x1+=dx;s.y1+=dy;s.x2+=dx;s.y2+=dy;
    }
    return m;
  }

  function copyHole(model,holePoly,dx,dy){
    const m=normalize(model);
    const segs=findHoleSegments(m,holePoly);
    if(!segs.length)throw Error('No se encontraron trazos editables para copiar.');
    const group='copy-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    for(const s of segs){
      m.cutSegments.push({x1:s.x1+dx,y1:s.y1+dy,x2:s.x2+dx,y2:s.y2+dy,type:s.type||'CUT',vectorGroup:group,vectorCreated:true});
    }
    return m;
  }

  function deleteHole(model,holePoly){
    const m=normalize(model);
    const segs=findHoleSegments(m,holePoly);
    if(!segs.length)throw Error('No se encontraron trazos editables para eliminar.');
    m.cutSegments=m.cutSegments.filter(s=>!segs.some(t=>sameSeg(s,t)));
    return m;
  }

  function segmentIntersectsBox(s, box) {
    const { minX, maxX, minY, maxY } = box;
    const inBox = (x, y) => x >= minX - 1e-4 && x <= maxX + 1e-4 && y >= minY - 1e-4 && y <= maxY + 1e-4;
    if (inBox(s.x1, s.y1) || inBox(s.x2, s.y2)) return true;
    const ccw = (p, q, r) => (r.y - p.y) * (q.x - p.x) > (q.y - p.y) * (r.x - p.x);
    const intersect = (p1, p2, p3, p4) => (ccw(p1, p3, p4) !== ccw(p2, p3, p4)) && (ccw(p1, p2, p3) !== ccw(p1, p2, p4));
    const p1 = { x: s.x1, y: s.y1 }, p2 = { x: s.x2, y: s.y2 };
    const bTL = { x: minX, y: maxY }, bTR = { x: maxX, y: maxY };
    const bBL = { x: minX, y: minY }, bBR = { x: maxX, y: minY };
    return intersect(p1, p2, bTL, bTR) || intersect(p1, p2, bTR, bBR) || intersect(p1, p2, bBR, bBL) || intersect(p1, p2, bBL, bTL);
  }

  function selectInBox(model, box) {
    const cuts = (model.cutSegments || []).map((s, index) => ({ s, kind: 'cut', index })).filter(item => segmentIntersectsBox(item.s, box));
    const folds = (model.foldSegments || []).map((s, index) => ({ s, kind: 'fold', index })).filter(item => segmentIntersectsBox(item.s, box));
    return [...cuts, ...folds];
  }

  function moveSegments(model, selectedItems, dx, dy) {
    const m = normalize(model);
    for (const item of selectedItems) {
      const seg = list(m, item.kind)[item.index];
      if (seg) {
        seg.x1 += dx; seg.y1 += dy; seg.x2 += dx; seg.y2 += dy;
        delete seg.vectorGroup;
      }
    }
    return m;
  }

  function copySegments(model, selectedItems, dx, dy) {
    const m = normalize(model);
    const group = 'copy-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    for (const item of selectedItems) {
      const seg = list(m, item.kind)[item.index];
      if (seg) {
        list(m, item.kind).push(line(
          { x: seg.x1 + dx, y: seg.y1 + dy },
          { x: seg.x2 + dx, y: seg.y2 + dy },
          { type: item.kind === 'fold' ? 'FOLD' : 'CUT', vectorGroup: group, vectorCreated: true }
        ));
      }
    }
    return m;
  }

  function deleteSegments(model, selectedItems, box = null) {
    const m = normalize(model);
    const cutIndices = new Set(selectedItems.filter(i => i.kind === 'cut').map(i => i.index));
    const foldIndices = new Set(selectedItems.filter(i => i.kind === 'fold').map(i => i.index));
    m.cutSegments = m.cutSegments.filter((_, idx) => !cutIndices.has(idx));
    m.foldSegments = m.foldSegments.filter((_, idx) => !foldIndices.has(idx));
    if (Array.isArray(m.faces)) {
      m.faces = m.faces.map(f => {
        if (!Array.isArray(f.holes) || !f.holes.length) return f;
        const remainingHoles = f.holes.filter(hole => {
          if (box) {
            const inBox = hole.every(p => p.x >= box.minX - 2 && p.x <= box.maxX + 2 && p.y >= box.minY - 2 && p.y <= box.maxY + 2);
            if (inBox) return false;
          }
          return true;
        });
        return { ...f, holes: remainingHoles };
      });
    }
    return m;
  }

  function clipSegmentToBox(s, box) {
    const dx = s.x2 - s.x1;
    const dy = s.y2 - s.y1;
    let t0 = 0;
    let t1 = 1;
    const checks = [
      [-dx, s.x1 - box.minX],
      [dx, box.maxX - s.x1],
      [-dy, s.y1 - box.minY],
      [dy, box.maxY - s.y1]
    ];
    for (const [p, q] of checks) {
      if (Math.abs(p) < 1e-12) {
        if (q < -1e-6) return null;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return null;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return null;
          if (r < t1) t1 = r;
        }
      }
    }
    if (t1 < t0) return null;
    return [t0, t1];
  }

  function eraseInBox(model, box) {
    const items = selectInBox(model, box);
    return deleteSegments(model, items, box);
  }

  function erasePartialInBox(model, box) {
    const m = normalize(model);
    const clipList = (segs, kind) => {
      const out = [];
      for (const s of segs) {
        const clipped = clipSegmentToBox(s, box);
        if (!clipped) {
          out.push(s);
          continue;
        }
        const [t0, t1] = clipped;
        const dx = s.x2 - s.x1;
        const dy = s.y2 - s.y1;
        const fullLen = Math.hypot(dx, dy);
        if (t0 > 1e-4 && t0 * fullLen >= 1e-3) {
          out.push(line(
            { x: s.x1, y: s.y1 },
            { x: s.x1 + t0 * dx, y: s.y1 + t0 * dy },
            { type: kind === 'fold' ? 'FOLD' : 'CUT' }
          ));
        }
        if (t1 < 1 - 1e-4 && (1 - t1) * fullLen >= 1e-3) {
          out.push(line(
            { x: s.x1 + t1 * dx, y: s.y1 + t1 * dy },
            { x: s.x2, y: s.y2 },
            { type: kind === 'fold' ? 'FOLD' : 'CUT' }
          ));
        }
      }
      return out;
    };
    m.cutSegments = clipList(m.cutSegments, 'cut');
    m.foldSegments = clipList(m.foldSegments, 'fold');
    return m;
  }

  function stretch(model, box, dx, dy, isCopy = false) {
    const m = normalize(model);
    const inBox = (x, y) => x >= box.minX - 1e-4 && x <= box.maxX + 1e-4 && y >= box.minY - 1e-4 && y <= box.maxY + 1e-4;

    if (isCopy) {
      const group = 'copy-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      for (const kind of ['cut', 'fold']) {
        const segs = list(m, kind);
        const originalCount = segs.length;
        for (let i = 0; i < originalCount; i++) {
          const s = segs[i];
          const in1 = inBox(s.x1, s.y1), in2 = inBox(s.x2, s.y2);
          if (in1 && in2) {
            segs.push(line(
              { x: s.x1 + dx, y: s.y1 + dy },
              { x: s.x2 + dx, y: s.y2 + dy },
              { type: kind === 'fold' ? 'FOLD' : 'CUT', vectorGroup: group, vectorCreated: true }
            ));
          } else if (in1 || in2) {
            const p1 = in1 ? { x: s.x1 + dx, y: s.y1 + dy } : { x: s.x1, y: s.y1 };
            const p2 = in2 ? { x: s.x2 + dx, y: s.y2 + dy } : { x: s.x2, y: s.y2 };
            segs.push(line(p1, p2, { type: kind === 'fold' ? 'FOLD' : 'CUT', vectorGroup: group, vectorCreated: true }));
          }
        }
      }
      return m;
    }

    for (const kind of ['cut', 'fold']) {
      for (const s of list(m, kind)) {
        const in1 = inBox(s.x1, s.y1);
        const in2 = inBox(s.x2, s.y2);
        if (in1 && in2) {
          s.x1 += dx; s.y1 += dy;
          s.x2 += dx; s.y2 += dy;
          delete s.vectorGroup;
        } else if (in1 && !in2) {
          s.x1 += dx; s.y1 += dy;
          delete s.vectorGroup;
        } else if (!in1 && in2) {
          s.x2 += dx; s.y2 += dy;
          delete s.vectorGroup;
        }
      }
    }
    return m;
  }
  function classify(model,ref,kind){
    const m=normalize(model),s=get(m,ref);if(!s)throw Error('Selecciona una línea.');
    if(ref.kind===kind)return m;
    list(m,ref.kind).splice(ref.index,1);list(m,kind).push({...s,type:kind==='cut'?'CUT':'FOLD'});return m;
  }
  function erase(model,ref){
    const m=normalize(model),s=get(m,ref);if(!s)throw Error('Selecciona un trazo para borrar.');
    if(s.vectorGroup) {
      m.cutSegments=m.cutSegments.filter(t=>t.vectorGroup!==s.vectorGroup);
      m.foldSegments=m.foldSegments.filter(t=>t.vectorGroup!==s.vectorGroup);
    }else list(m,ref.kind).splice(ref.index,1);
    return m;
  }
  function addLine(model,p,q,kind){
    if(distance(p,q)<0.05)throw Error('La línea debe medir al menos 0,05 mm.');
    const m=normalize(model);list(m,kind).push(line(p,q,{type:kind==='cut'?'CUT':'FOLD',vectorCreated:true}));return m;
  }
  function circle(model,center,radius,kind){
    if(!Number.isFinite(radius)||radius<0.1||radius>5000)throw Error('El radio debe estar entre 0,1 y 5000 mm.');
    const m=normalize(model),count=Math.min(512,Math.max(48,Math.ceil(Math.PI/Math.acos(Math.max(-1,1-0.01/radius)))));
    const group='circle-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    for(let i=0;i<count;i++){
      const at=t=>({x:center.x+radius*Math.cos(t),y:center.y+radius*Math.sin(t)});
      list(m,kind).push(line(at(i*2*Math.PI/count),at((i+1)*2*Math.PI/count),{type:kind==='cut'?'CUT':'FOLD',vectorGroup:group,vectorCreated:true}));
    }return m;
  }
  function intersection(p,v,q,w){
    const cross=(a,b)=>a.x*b.y-a.y*b.x,den=cross(v,w);if(Math.abs(den)<EPS)return null;
    const d={x:q.x-p.x,y:q.y-p.y};return {t:cross(d,w)/den,u:cross(d,v)/den};
  }
  function collide(model,ref,click,extend){
    const m=normalize(model),s=get(m,ref);if(!s)throw Error('Selecciona una línea.');
    const start=distance(click,a(s))<=distance(click,b(s))?a(s):b(s),other=distance(click,a(s))<=distance(click,b(s))?b(s):a(s);
    const v=extend?{x:start.x-other.x,y:start.y-other.y}:{x:other.x-start.x,y:other.y-start.y};
    let best=Infinity;
    for(const kind of ['cut','fold'])list(m,kind).forEach((target,index)=>{
      if(kind===ref.kind&&index===ref.index)return;
      const i=intersection(start,v,a(target),{x:target.x2-target.x1,y:target.y2-target.y1});
      if(i&&i.t>EPS&&(extend||i.t<1-EPS)&&i.u>=-EPS&&i.u<=1+EPS)best=Math.min(best,i.t);
    });
    if(extend&&Array.isArray(m.guides)){
      for(const g of m.guides){
        const def=guideLineDef(g);
        const i=intersection(start,v,def.p,def.v);
        if(i&&i.t>EPS)best=Math.min(best,i.t);
      }
    }
    if(!Number.isFinite(best))throw Error(extend?'No hay colisión delante de ese extremo.':'No hay una intersección interior para contraer ese extremo.');
    const p={x:start.x+v.x*best,y:start.y+v.y*best};
    if(distance(start,a(s))<EPS){s.x1=p.x;s.y1=p.y;}else{s.x2=p.x;s.y2=p.y;}
    delete s.vectorGroup;return m;
  }
  function computeIntersectEndpoints(s,t,clickFirst,clickSecond){
    const v={x:s.x2-s.x1,y:s.y2-s.y1},w={x:t.x2-t.x1,y:t.y2-t.y1};
    const i=intersection(a(s),v,a(t),w);
    if(!i)return null;
    const vertex={x:s.x1+i.t*v.x,y:s.y1+i.t*v.y};
    const pickKeep=(seg,param,click)=>{
      if(param<=EPS)return 'b';
      if(param>=1-EPS)return 'a';
      if(click&&Number.isFinite(click.x)&&Number.isFinite(click.y)){
        const dx=seg.x2-seg.x1,dy=seg.y2-seg.y1,l2=dx*dx+dy*dy;
        if(l2>EPS){
          const u=((click.x-seg.x1)*dx+(click.y-seg.y1)*dy)/l2;
          return u<param?'a':'b';
        }
      }
      return distance(vertex,a(seg))>=distance(vertex,b(seg))?'a':'b';
    };
    const keepS=pickKeep(s,i.t,clickFirst);
    const keepT=pickKeep(t,i.u,clickSecond);
    const fixedS=keepS==='a'?a(s):b(s);
    const fixedT=keepT==='a'?a(t):b(t);
    if(distance(fixedS,vertex)<1e-3||distance(fixedT,vertex)<1e-3)return null;
    return {vertex,keepS,keepT,fixedS,fixedT,movedS:keepS==='a'?b(s):a(s),movedT:keepT==='a'?b(t):a(t)};
  }
  function intersectPreview(model,first,second,clickFirst,clickSecond){
    if(!model||!first||!second)return null;
    if(first.kind===second.kind&&first.index===second.index)return null;
    const s=get(model,first),t=get(model,second);
    if(!s||!t)return null;
    return computeIntersectEndpoints(s,t,clickFirst,clickSecond);
  }
  function intersectLines(model,first,second,clickFirst,clickSecond){
    if(!first||!second)throw Error('Selecciona dos líneas para calcular su intersección.');
    if(first.kind===second.kind&&first.index===second.index)throw Error('Selecciona otra línea diferente.');
    const m=normalize(model),s=get(m,first),t=get(m,second);
    if(!s||!t)throw Error('Selecciona dos líneas válidas.');
    const res=computeIntersectEndpoints(s,t,clickFirst,clickSecond);
    if(!res)throw Error('Las líneas son paralelas o colineales y no se cruzan.');
    if(res.keepS==='a'){s.x2=res.vertex.x;s.y2=res.vertex.y;}else{s.x1=res.vertex.x;s.y1=res.vertex.y;}
    if(res.keepT==='a'){t.x2=res.vertex.x;t.y2=res.vertex.y;}else{t.x1=res.vertex.x;t.y1=res.vertex.y;}
    delete s.vectorGroup;delete t.vectorGroup;
    return m;
  }
  function corner(model,first,second,value,rounded){
    if(first.kind!==second.kind)throw Error('Las dos líneas deben ser del mismo tipo: corte o hendido.');
    if(first.index===second.index)throw Error('Selecciona otra línea.');
    if(!(Number.isFinite(value)&&value>0))throw Error('Indica una medida positiva en milímetros.');
    const m=normalize(model),s=get(m,first),t=get(m,second);
    const v={x:s.x2-s.x1,y:s.y2-s.y1},w={x:t.x2-t.x1,y:t.y2-t.y1},i=intersection(a(s),v,a(t),w);
    if(!i)throw Error('Las líneas paralelas no forman una esquina.');
    const vertex={x:s.x1+i.t*v.x,y:s.y1+i.t*v.y};
    // Retain the end farther from the corner, trimming the near end.
    const farS=distance(vertex,a(s))>distance(vertex,b(s))?a(s):b(s),farT=distance(vertex,a(t))>distance(vertex,b(t))?a(t):b(t);
    const lenS=distance(vertex,farS),lenT=distance(vertex,farT);
    const u={x:(farS.x-vertex.x)/lenS,y:(farS.y-vertex.y)/lenS},z={x:(farT.x-vertex.x)/lenT,y:(farT.y-vertex.y)/lenT};
    const angle=Math.acos(Math.max(-1,Math.min(1,u.x*z.x+u.y*z.y)));
    if(!Number.isFinite(angle)||angle<1e-4||Math.PI-angle<1e-4)throw Error('La esquina no admite este ajuste.');
    const offset=rounded?value/Math.tan(angle/2):value;
    if(offset>=lenS-0.01||offset>=lenT-0.01)throw Error('La medida es demasiado grande para esas líneas.');
    const p={x:vertex.x+u.x*offset,y:vertex.y+u.y*offset},q={x:vertex.x+z.x*offset,y:vertex.y+z.y*offset};
    Object.assign(s,line(farS,p));Object.assign(t,line(q,farT));delete s.vectorGroup;delete t.vectorGroup;
    const extra={type:first.kind==='cut'?'CUT':'FOLD',vectorCreated:true};
    if(!rounded)list(m,first.kind).push(line(p,q,extra));
    else {
      const bisLen=Math.hypot(u.x+z.x,u.y+z.y),d=value/Math.sin(angle/2);
      const c={x:vertex.x+(u.x+z.x)/bisLen*d,y:vertex.y+(u.y+z.y)/bisLen*d};
      const start=Math.atan2(p.y-c.y,p.x-c.x),end=Math.atan2(q.y-c.y,q.x-c.x);
      let sweep=end-start;while(sweep>Math.PI)sweep-=2*Math.PI;while(sweep< -Math.PI)sweep+=2*Math.PI;
      const count=Math.min(256,Math.max(8,Math.ceil(Math.abs(sweep)/0.05)));let previous=p;
      for(let n=1;n<=count;n++){const next=n===count?q:{x:c.x+value*Math.cos(start+sweep*n/count),y:c.y+value*Math.sin(start+sweep*n/count)};list(m,first.kind).push(line(previous,next,extra));previous=next;}
    }return m;
  }
  function scale(model, factor, origin = null, selectedItems = null) {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) throw Error('El factor de escala debe ser mayor que 0.');
    const m = normalize(model);
    const b = m.bounds || { minX: 0, maxX: m.blankWidthMm || 0, minY: 0, maxY: m.blankHeightMm || 0 };
    const ox = origin && Number.isFinite(origin.x) ? origin.x : (b.minX + b.maxX) * 0.5;
    const oy = origin && Number.isFinite(origin.y) ? origin.y : (b.minY + b.maxY) * 0.5;
    const scalePt = p => ({ x: ox + (p.x - ox) * f, y: oy + (p.y - oy) * f });
    const scaleSeg = s => {
      s.x1 = ox + (s.x1 - ox) * f;
      s.y1 = oy + (s.y1 - oy) * f;
      s.x2 = ox + (s.x2 - ox) * f;
      s.y2 = oy + (s.y2 - oy) * f;
    };
    if (Array.isArray(selectedItems) && selectedItems.length > 0) {
      for (const item of selectedItems) {
        const seg = list(m, item.kind)[item.index];
        if (seg) {
          scaleSeg(seg);
          delete seg.vectorGroup;
        }
      }
    } else {
      m.cutSegments.forEach(scaleSeg);
      m.foldSegments.forEach(scaleSeg);
      if (Array.isArray(m.sizeArrowData)) {
        m.sizeArrowData = m.sizeArrowData.map(a => ({
          ...a,
          p1: a.p1 ? scalePt(a.p1) : a.p1,
          p2: a.p2 ? scalePt(a.p2) : a.p2,
          tpointer: a.tpointer ? { ...a.tpointer, ...scalePt(a.tpointer) } : a.tpointer
        }));
      }
      if (Array.isArray(m.outsideArrowData)) {
        m.outsideArrowData = m.outsideArrowData.map(a => ({
          ...a,
          p1: a.p1 ? scalePt(a.p1) : a.p1,
          p2: a.p2 ? scalePt(a.p2) : a.p2,
          tpointer: a.tpointer ? { ...a.tpointer, ...scalePt(a.tpointer) } : a.tpointer
        }));
      }
      if (m.boxDimensionsMm) {
        m.boxDimensionsMm = {
          length: +(m.boxDimensionsMm.length * f).toFixed(2),
          width: +(m.boxDimensionsMm.width * f).toFixed(2),
          depth: +(m.boxDimensionsMm.depth * f).toFixed(2)
        };
      }
    }
    return m;
  }

  function rebuild(model,engine){
    const m=normalize(model),all=[...m.cutSegments,...m.foldSegments];
    if(Array.isArray(model.guides))m.guides=clone(model.guides);
    if(Array.isArray(model.bezierPaths))m.bezierPaths=clone(model.bezierPaths);
    if(Array.isArray(model.regionFills))m.regionFills=clone(model.regionFills);
    if(model.isNewBlankFile)m.isNewBlankFile=true;
    if(model.viewportBounds)m.viewportBounds=clone(model.viewportBounds);
    if(!all.length){
      if(m.isNewBlankFile){
        m.bounds=m.viewportBounds?clone(m.viewportBounds):{minX:-250,maxX:250,minY:-200,maxY:200,width:500,height:400};
        m.blankWidthMm=m.bounds.width;m.blankHeightMm=m.bounds.height;
        m.bleedSegments=[];m.bleedSegmentsMm=[];
        m.totalCutLengthMm=0;m.totalFoldLengthMm=0;
        m.faces=[];m.hinges=[];m.rootFaceId=null;m.totalAreaMm2=0;
        m.vector3DStale=true;m.vectorWarning='';
        return m;
      }
      throw Error('El plano debe conservar al menos un trazo.');
    }
    if(all.length>15000)throw Error('El plano supera el límite de 15000 segmentos editables.');
    const xs=all.flatMap(s=>[s.x1,s.x2]),ys=all.flatMap(s=>[s.y1,s.y2]);
    if(![...xs,...ys].every(Number.isFinite))throw Error('Hay coordenadas no válidas.');
    const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
    m.bounds={minX,maxX,minY,maxY,width:Math.max(.01,maxX-minX),height:Math.max(.01,maxY-minY)};
    m.blankWidthMm=m.bounds.width;m.blankHeightMm=m.bounds.height;m.bleedSegments=[];m.bleedSegmentsMm=[];
    const length=s=>Math.hypot(s.x2-s.x1,s.y2-s.y1);
    m.totalCutLengthMm=m.cutSegments.reduce((sum,s)=>sum+length(s),0);m.totalFoldLengthMm=m.foldSegments.reduce((sum,s)=>sum+length(s),0);
    try {
      const sub=engine.buildPlanarSubdivision({...m,cutSegmentsMm:m.cutSegments,foldSegmentsMm:m.foldSegments});
      const overlap=(x,y)=>Math.max(0,Math.min(x.maxX,y.maxX)-Math.max(x.minX,y.minX))*Math.max(0,Math.min(x.maxY,y.maxY)-Math.max(x.minY,y.minY));
      const used=new Set();
      // Keep pre-existing empty notches empty. The planar solver can produce
      // tiny closed regions where a slot touches a fold at its endpoints.
      const onOldSegment=p=>[...model.cutSegments,...model.foldSegments].filter(s=>!s.vectorCreated).some(s=>{
        const dx=s.x2-s.x1,dy=s.y2-s.y1,t=((p.x-s.x1)*dx+(p.y-s.y1)*dy)/(dx*dx+dy*dy||1);
        return t>=-EPS&&t<=1+EPS&&Math.hypot(p.x-s.x1-t*dx,p.y-s.y1-t*dy)<0.06;
      });
      const inOldMaterial=p=>model.faces.some(f=>engine.pointInPolygon(p,f.polygon)&&!(f.holes||[]).some(h=>engine.pointInPolygon(p,h)));
      const hasOldMaterial=f=>inOldMaterial(f.centroid)||f.points.some((p,i)=>{
        const q=f.points[(i+1)%f.points.length];
        return inOldMaterial({x:(p.x+q.x)*.495+f.centroid.x*.01,y:(p.y+q.y)*.495+f.centroid.y*.01});
      });
      const physicalFaces=sub.faces.filter(f=>hasOldMaterial(f)||!f.points.every((p,i)=>{
        const q=f.points[(i+1)%f.points.length];return onOldSegment(p)&&onOldSegment({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
      }));
      if(!physicalFaces.length)throw Error('No quedan contornos materiales cerrados.');
      m.faces=physicalFaces.map(f=>{
        const old=model.faces.filter(o=>!used.has(o.id)).sort((a,b)=>overlap(f.bbox,b.bounds)/Math.max(1,b.bounds.width*b.bounds.height)-overlap(f.bbox,a.bounds)/Math.max(1,a.bounds.width*a.bounds.height))[0];
        const match=old&&overlap(f.bbox,old.bounds)>0;
        if(match)used.add(old.id);
        return {...f,polygon:f.points,bounds:f.bbox,area:f.areaMm2,label:match?old.label:f.name,
          role:match?old.role:f.role,pacdoraName:match?old.pacdoraName:undefined,shortName:match?old.shortName:undefined};
      });
      const faceIds=new Set(m.faces.map(f=>f.id));
      m.hinges=sub.hinges.filter(h=>faceIds.has(h.parentId)&&faceIds.has(h.childId)).map(h=>{
        const old=(model.hinges||[]).find(o=>(distance(o.p1,h.p1)<.1&&distance(o.p2,h.p2)<.1)||(distance(o.p2,h.p1)<.1&&distance(o.p1,h.p2)<.1));
        const direction=old&&distance(old.p1,h.p2)<.1?-1:1;
        const isFlatBridge=Boolean(h.isOrphanBridge||h.defaultAngle===0);
        return {...h,parentFaceId:h.parentId,childFaceId:h.childId,length:h.lengthMm,
          defaultAngle:isFlatBridge?0:(old?(old.defaultAngle??90)*direction:90),
          pacdoraFoldName:old?.pacdoraFoldName,animSteps:isFlatBridge?undefined:old?.animSteps?.map(s=>({...s,deltaDeg:s.deltaDeg*direction}))};
      });
      m.rootFaceId=sub.rootFaceId;m.totalAreaMm2=sub.totalAreaMm2;
      const oldRoot=model.faces.find(f=>f.id===model.rootFaceId);
      const root=oldRoot&&m.faces.slice().sort((a,b)=>overlap(b.bounds,oldRoot.bounds)-overlap(a.bounds,oldRoot.bounds))[0];
      if(root){try {const rerooted=engine.rerootDielineModel(m,root.id,{keepDimensionBase:true});m.faces=rerooted.faces;m.hinges=rerooted.hinges;m.rootFaceId=root.id;}catch{
        // Disconnected closed pieces stay visible in the flat preview.
        m.rootFaceId=root.id;m.faces=m.faces.map(f=>({...f,isRoot:f.id===root.id,parentId:f.id===root.id?null:f.parentId}));
      }}
      if(model.hasExplicitBase){
        m.hasExplicitBase=true;
        const oldDimBase=model.faces.find(f=>f.id===(model.dimensionBaseFaceId??model.rootFaceId));
        const dimBase=oldDimBase&&m.faces.slice().sort((a,b)=>overlap(b.bounds,oldDimBase.bounds)-overlap(a.bounds,oldDimBase.bounds))[0];
        if(dimBase){
          m.dimensionBaseFaceId=dimBase.id;
          const userArrows=(m.sizeArrowData||[]).filter(a=>a.isUserCreated);
          const autoArrows=typeof engine.generateSizeArrowData==='function'?engine.generateSizeArrowData(m):[];
          m.sizeArrowData=[...autoArrows,...userArrows];
          if(typeof engine.generateOutsideArrowData==='function')m.outsideArrowData=engine.generateOutsideArrowData(m);
        }
      }
      if(model.hasExplicitSupport)m.hasExplicitSupport=true;
      m.totalAreaMm2=m.faces.reduce((sum,f)=>sum+f.areaMm2,0);
      m.vector3DStale=false;
      // A dangling outer cut cannot define a physical panel yet.
      m.vectorWarning=m.faces.length<model.faces.length?'El 3D muestra los contornos cerrados que quedan. Revisa las zonas abiertas.':'';
    }catch(error){
      m.faces=[];m.hinges=[];m.rootFaceId=null;m.totalAreaMm2=0;m.vector3DStale=true;
      m.vectorWarning='Contorno abierto: cierra el plano para recuperar el modelo 3D.';
    }
    return engine.enforceFlapLengthLimit(m);
  }
  return {normalize,hit,snap,classify,erase,addLine,rectangle,circle,handle,addGuide,hitGuide,findNearestReference,parallelDistanceToPoint,parallelEntityPreview,addParallelEntity,parallelGuideParams,addParallelGuide,evalCubicBezier,sampleBezierPathPoints,upsertBezierPath,hitBezierControl,getReferenceSegments,moveReference,moveSegmentEndpoint,copyReference,eraseSegmentSpan,selectConnectedChain,selectShortestConnectedPath,groupSegments,ungroupSegments,setStrokeColor,setSegmentsColor,clearStrokeColors,mirrorSegments,rotateArraySegments,deleteGuide,clearGuides,collide,intersectPreview,intersectLines,corner,scale,rebuild,get,findHoleSegments,moveHole,copyHole,deleteHole,segmentIntersectsBox,selectInBox,moveSegments,copySegments,deleteSegments,eraseInBox,erasePartialInBox,stretch};
});
