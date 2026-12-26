// Draw the header once per size, independently of metric sampling.
(() => {
  const canvas = document.querySelector('#terrain');
  const ctx = canvas.getContext('2d');
  const tau = 2 * Math.PI;
  function render() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2.5, Math.max(1.5, window.devicePixelRatio));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let seed = 37;
    const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const hash = Array.from({length: 4096}, () => rand() - .5);
    function noise(n) {
      const a = Math.floor(n), t = n - a;
      return hash[a & 4095] + (hash[(a + 1) & 4095] - hash[a & 4095]) * t * t * (3 - 2 * t);
    }
    function haze(x, y, rx, ry, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const glow = ctx.createRadialGradient(0, 0, .03, 0, 0, 1);
      glow.addColorStop(0, color); glow.addColorStop(1, '#10cfcb00');
      ctx.fillStyle = glow; ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    haze(.8*w, .76*h, .47*w, 1.2*h, '#007c8099');
    haze(.76*w, .56*h, .22*w, .55*h, '#22b49e44');
    // Very faint survey grid and suspended points.
    ctx.fillStyle = '#70f4ef0b';
    for (let x=w; x>0; x-=44) ctx.fillRect(x,0,.65,h);
    for (let y=18; y<h; y+=44) ctx.fillRect(0,y,w,.65);
    for (let i=0; i<w*.38; i++) {
      const x=(.27+rand()*.73)*w, y=rand()*h*.87, s=rand()**3;
      ctx.globalAlpha=.16+rand()*.65;
      ctx.fillStyle='#76fff0';
      ctx.fillRect(x,y,.6+s,.6+s);
      if (s>.91) {
        haze(x,y,7,7,'#52fff39c');
        ctx.fillStyle='#5bffec55'; ctx.fillRect(x,y,.65,rand()*74);
      }
    }
    ctx.globalAlpha=1;
    function ridge(knots, shift, strength, warp, tint) {
      // A succession of depth slices, anchored at a hand-shaped skyline.
      const step = Math.max(2.2, w / 466);
      const samples = Math.ceil(w / step);
      const start = Math.floor(samples * .18);
      const heights = [];
      let k = 1;
      for (let i=start; i<=samples; i++) {
        const x=i/samples;
        while (x>knots[k][0]) k++;
        const [x1,a] = knots[k-1], [x2,b] = knots[k];
        const t=(x-x1)/(x2-x1);
        const shape = a+(b-a)*(.57*t+.43*t*t*(3-2*t));
        const n = x * 51 + shift;
        heights[i] = shape + warp * (.045*noise(n)+.021*noise(n*3)+.009*noise(n*9));
      }
      const xAt = i => i*w/samples;
      ctx.beginPath(); ctx.moveTo(xAt(start),h);
      for (let i=start; i<=samples; i++) ctx.lineTo(xAt(i),heights[i]*h);
      ctx.lineTo(w,h); ctx.closePath();
      const base=ctx.createLinearGradient(0,h*.05,0,h);
      base.addColorStop(0,'#0b494b'); base.addColorStop(.53,'#0a252e'); base.addColorStop(1,'#08141f');
      ctx.fillStyle=base;
      ctx.shadowColor=`rgba(47,255,219,${strength*.32})`;ctx.shadowBlur=26;
      ctx.fill();ctx.shadowBlur=0;
      ctx.strokeStyle=`rgba(75,251,224,${strength*.76})`;ctx.lineWidth=.85;ctx.stroke();
      const rows=64;
      const last=[];
      for (let j=0;j<rows;j++) {
        const z=j/(rows-1), spread=z**1.4;
        const points=[];
        ctx.beginPath();
        for (let i=start;i<=samples;i++) {
          const u=i/samples, n=shift+u*38;
          const x=xAt(i)+(u-.7)*w*spread*.43+Math.sin(z*5+n*.4)*z*22;
          const waviness = .096*noise(n+z*1.2)+.045*noise(n*2.7-z*2)+.025*noise(n*5-z*5);
          const y=h*(heights[i]*(1-spread)+spread*1.12+Math.sin(z*Math.PI)*
            (waviness*warp+Math.sin(u*47+z*4)*.06+Math.cos(u*23+shift-z*4)*.06));
          points.push([x,y]);
          ctx.lineTo(x,y);
        }
        const light=strength*(.12+.42*(1-z)**5);
        ctx.strokeStyle=`rgba(${tint},${light*(j%4===0?1:.52)})`;
        ctx.lineWidth=.64; ctx.stroke();
        ctx.fillStyle=`rgb(${tint})`;
        for (let i=0; i<points.length; i++) {
          const [x,y]=points[i];
          if (y>h+1) continue;
          const slope = i ? (points[i-1][1]-y)/step : 0;
          const illum = Math.min(1.25,Math.max(.16,.62+slope*.87+noise(i*.07+shift+z*.9)*.7));
          ctx.globalAlpha=Math.min(1,strength*illum*(.58+rand()*.84)*(1-z*.62));
          const size = (.85+rand()*.7)*(1-z*.26);
          ctx.fillRect(x-size/2,y-size/2,size,size);
          if (last[i] && i%2===0) {
            ctx.beginPath(); ctx.moveTo(...last[i]); ctx.lineTo(x,y);
            ctx.strokeStyle=`rgba(${tint},.26)`;ctx.stroke();
          }
          last[i]=points[i];
          if (j===0) {
            for (let p=0;p<7;p++) {
              const d=rand()**3;
              ctx.globalAlpha=strength*(1-d)*rand()*.92;
              ctx.fillRect(x+rand()*5-2,y-d*30,rand()+.5,rand()+.45);
            }
          }
        }
        ctx.globalAlpha=1;
      }
    }
    ridge([[0,.93],[.33,.73],[.43,.55],[.48,.59],[.54,.41],[.592,.49],[.655,.305],[.72,.44],[.82,.32],[.89,.42],[.946,.22],[1,.36]],12,.43,1.28,'55,190,196');
    ridge([[0,1],[.33,.86],[.44,.69],[.505,.6],[.55,.64],[.63,.48],[.66,.5],[.694,.39],[.722,.356],[.77,.16],[.784,.196],[.823,.365],[.84,.35],[.908,.56],[.96,.46],[1,.53]],62,.98,1.22,'72,245,221');
    ridge([[0,1.2],[.31,.89],[.44,.79],[.535,.58],[.585,.49],[.636,.62],[.69,.69],[.748,.566],[.807,.65],[.86,.46],[.91,.4],[.95,.51],[1,.36]],312,.77,.81,'46,214,209');
    ridge([[0,1.2],[.32,1.06],[.485,.82],[.57,.894],[.642,.78],[.693,.705],[.778,.83],[.852,.76],[.943,.585],[1,.64]],521,.52,.69,'52,202,201');
    const shade=ctx.createLinearGradient(0,h*.62,0,h);
    shade.addColorStop(0,'#08131f00');shade.addColorStop(1,'#07131dd6');
    ctx.fillStyle=shade;ctx.fillRect(0,0,w,h);
  }
  new ResizeObserver(render).observe(canvas);
})();
