'use strict';

// iDrive's detail pane describes the setting beside it. Both scenes are static
// previews, deliberately independent of the live camera and instrument feed.
const sedan = require('./sedan');
const bg = '#0b0d10';
const amber = '#ff7536';

function speaker(cv,x,y,ink) {
    cv.polyline([[x-25,y-7],[x-17,y-7],[x-4,y-17],[x-4,y+17],
        [x-17,y+7],[x-25,y+7],[x-25,y-7]],2.6,ink);
    for(const r of [12,20]) cv.arc(x-1,y,r-2,r+0.5,37,143,ink,{round:true});
}

function intersection(cv, on, g12) {
    // Converging lanes and the lights of the stop line.
    const xx=1226;
    cv.gradientRect(957,149,643,251,[[0,bg],[0.34,'#161c24'],[0.52,'#30363d'],[1,bg]]);
    cv.rampRect(957,251,643,2,0,['#7b869100','#b1bec790','#6f778700']);
    for(let i=0;i<5;i++) {
        const y=248-4*i, left=977+62*i, right=1573-69*i;
        cv.line(left,y-12+i,left,y+12-i,2,'#424b56');
        cv.line(left,y-11+i,left+12,y-11+i,2,'#a4a8ae');
        cv.line(right,y-12+i,right,y+12-i,2,'#424b56');
        cv.line(right-12,y-11+i,right,y-11+i,2,'#a4a8ae');
    }
    cv.quad([[xx-96,252],[xx+96,252],[1588,394],[960,394]],'#1c2127');
    for (const sign of [-1,1]) {
        const X = d=>xx+sign*d;
        // White shoulder lines, with reflectors receding towards the horizon.
        cv.quad([[X(86),252],[X(90),252],[X(270),392],[X(254),392]],'#737c84');
        cv.quad([[X(92),252],[X(95),252],[X(269),392],[X(265),392]],'#38414a');
        for (let i=0;i<4;i++) {
            const d=7*i*i;
            cv.quad([[X(60+d),255+d],[X(66+d),255+d],[X(78+1.4*d),269+1.35*d],[X(70+1.3*d),269+1.35*d]],'#b4bdc8');
        }
    }
    cv.quad([[xx-128,291],[xx+128,291],[xx+139,298],[xx-139,298]],'#9197a1');
    cv.gradientRect(958,280,642,121,[[0,'#0b0d1000'],[0.57,'#0b0d1075'],[1,bg]]);
    cv.rampRect(958,140,642,262,0,[bg,'#0b0d1000','#0b0d1000','#0b0d1000',bg]);

    // Signal on the far shoulder, separate from the illustrated car.
    const x=1466, y=131;
    cv.rampRect(x-6,y+122,12,53,1,['#191b1d','#72808a','#202429','#0b0c0d']);
    cv.rampRect(x-31,y-4,62,143,10,['#636f7b','#14191e','#0f1113','#323841']);
    cv.strokeRoundRect(x-31,y-4,62,143,10,1.5,'#737982');
    cv.roundRect(x-25,y,50,130,8,'#080a0c');
    for(let i=0;i<3;i++) {
        const yy=y+23+42*i;
        const lit=on && i===2;
        cv.circle(x,yy,19,'#222831');
        cv.arc(x,yy,18,19.5,-70,70,'#909ca9');
        cv.circle(x,yy+1,17,'#05080b');
        cv.circle(x,yy+1,15,['#592321','#493119',lit?'#04d55a':'#103626'][i]);
        if(lit) {
            for(let r=68;r>12;r-=5) cv.circle(x,yy,r,'#0aff7f09');
            cv.circle(x,yy+1,13,'#5aff95');
        }
        for(let a=-12;a<=12;a+=4) for(let b=-12;b<=12;b+=4) {
            if(a*a+b*b<=165) cv.circle(x+a,yy+b,1.1,lit?'#ecfff7':'#ffffff21');
        }
    }
    if (!g12(cv,'road',1048,179)) sedan(cv,xx-210,185);
}


// Subscale cluster. The preview shares the user's saved settings, never a speed
// reading. A curved bezel clips the sketch to the instrument opening.
function cluster(cv,cfg,field) {
    const x=995,y=143,w=562,h=186;
    cv.card(x-4,y-4,w+8,h+8,26,[[0,'#73787d'],[0.10,'#373d45'],[0.57,'#12151a'],[1,'#51565a']]);
    cv.roundRect(x-2,y-2,w+4,h+4,24,'#05060a');
    cv.card(x,y,w,h,22,[[0,'#0e1928'],[0.42,'#0a1119'],[1,'#06080b']]);

    // Route and road network, behind the map-to-instrument fade.
    const left=x+5, top=y+5, edge=x+353;
    cv.card(left,top,359,176,18,[[0,'#143653'],[0.48,'#185887'],[1,'#0c3d6c']]);
    const road = (ink,width,...p) => cv.polyline(p.map(([u,v])=>[x+u,y+v]),width,ink);
    for(let i=0;i<4;i++) {
        const d=42*i;
        road('#70a8d036',3,[12,31+d],[78,11+d],[133,27+d],[185,30+d],[243,12+d],[351,26+d]);
    }
    for(let i=0;i<5;i++){
        const d=68*i;
        road('#77bad339',3,[33+d,15],[59+d,96],[50+d,170]);
    }
    const ramp = [[19,111],[101,85],[165,81],[199,77],[257,48],[347,41]];
    road('#0b263e',12,...ramp);
    road('#759cbb',8,...ramp);
    const route=[[168,173],[168,117],[188,70],[187,12]];
    road('#051a30',26,...route);
    road('#7aa6cb',22,...route);
    road('#375879',3,[163,172],[163,117],[183,69],[182,11]);
    road('#16d1ff',6,[173,171],[173,117],[192,71],[192,14]);
    cv.quad([[x+174,y+98],[x+184,y+124],[x+173,y+119],[x+161,y+124]],'#ffffff');
    // Keep the visual scale large enough to distinguish all four blend widths.
    const blend=Math.round(cfg.feather*0.88);
    cv.rampRect(edge-blend,y+4,blend+16,178,0,['#0a111900','#0a11198c','#0a1119ff']);
    cv.gradientRect(x+6,y+124,369,57,[[0,'#06080b00'],[1,'#06080bf8']]);
    cv.gradientRect(x+9,y+6,363,38,[[0,'#06080bd2'],[1,'#06080b00']]);
    for(const [i,c] of ['#39b7fa','#33478f','#e12132'].entries()){
        const pos=edge-i*5;
        cv.quad([[pos+30,y+7],[pos+34,y+7],[pos-14,y+179],[pos-18,y+179]],c);
    }
    const cx=x+345+cfg.x, cy=y+91+cfg.y;
    const widget=field==='x'||field==='y';
    const preview=field==='dpf'||field==='health';
    if (field!=='regen' && (!preview || cfg[field])) {
        cv.roundRect(cx-56,cy-42,112,84,7,widget ? amber : '#577089');
        cv.card(cx-54,cy-40,108,80,6,[[0,'#1c2a38'],[1,'#0c1015']]);
        if (field==='health') {
            cv.strokeRoundRect(cx-28,cy-16,52,32,3,3,'#cef4ff');
            cv.fillRect(cx+26,cy-6,5,12,'#cef4ff');
            for(let i=0;i<4;i++) cv.fillRect(cx-23+i*11,cy-11,8,22,'#60c7aa');
        } else if (field==='dpf') {
            cv.strokeRoundRect(cx-23,cy-16,46,32,5,3,'#f1f3f5');
            for (let i=-1;i<=1;i++) {
                cv.fillRect(cx+28,cy+8*i-1,12,2,'#ced4d8');
                cv.fillRect(cx-40,cy+8*i-1,12,2,'#ced4d8');
                for (let j=-2;j<=2;j++) cv.circle(cx+j*7,cy+8*i,1.9,amber);
            }
        } else {
            for(let i=-3;i<=3;i++) {
                const a=[23,16,30,22,10,19,12][3+i];
                cv.roundRect(cx+10*i-3,cy-a,6,2*a,2,i>0?'#64baff':'#f3f6fa');
            }
        }
    }
    if(field==='regen' && cfg.regen) {
        cv.roundRect(x+32,y+128,272,42,6,'#090c11');
        cv.strokeRoundRect(x+32,y+128,272,42,6,1,'#c6d3e4');
        cv.roundRect(x+40,y+135,48,28,4,'#ff843d');
        cv.text('DPF',x+64,y+156,19,'#090c11',{align:'center',font:'bold'});
        cv.text('Regeneration active',x+97,y+156,20,'#f8f8fb');
        cv.strokeRoundRect(x+271,y+140,18,18,3,2,'#ff843d');
        cv.fillRect(x+265,y+148,6,2,'#ff843d');
        cv.fillRect(x+289,y+148,6,2,'#ff843d');
        for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) cv.circle(x+280+i*4,y+149+j*4,1.1,'#ff843d');
    }
    const digit=cfg.speed==='compact'?59:76;
    const style={align:'center',font:cfg.speed==='bold'?'bold':'label'};
    cv.text('0',x+472,y+111,digit,'#f8f8fb',style);
    cv.text('km/h',x+472,y+137,20,'#bacbd6',{align:'center'});
    cv.rampRect(x+416,y+151,110,3,1,['#677e98','#9baabe','#8f9ca5']);
    cv.rampRect(x+416,y+33,110,3,1,['#677e98','#9baabe','#8f9ca5']);
    // Gloss across the upper lip; remove square edges over the map.
    cv.strokeRoundRect(x+2,y+2,w-4,h-4,21,6,'#090d11');
    cv.rampRect(x+36,y,w-72,1,0,['#555f6900','#c8d8e6ab','#555f6900']);
}

module.exports={speaker,intersection,cluster};
