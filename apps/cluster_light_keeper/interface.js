'use strict';

// The HMI supplies the title and system bar. Keep navigation fixed below them.
const T = {
    bg: '#0b0d10', text: '#f5f6f7', dim: '#b3bbc4', line: '#424850',
    orange: '#ff733c', green: '#8fd9ac', amber: '#ffbc68', red: '#ff7765'
};
const MID = {align:'center'}, RIGHT = {align:'right'};
const tabs = [
    ['home', 'THE 7', 'HOME'],
    ['dpf', 'DPF Monitor', 'DPF'],
    ['display', 'Cluster display', 'DISPLAY'],
    ['status', 'Green light', 'STATUS'],
    ['rear', 'Rear cabin', 'REAR'],
    ['power', 'Vehicle services', 'POWER']
];

function tabIcon(cv, id, x, y, ink) {
    if(id==='monitor'||id==='dpf'||id==='regen'){
        cv.strokeRoundRect(x-16,y-13,32,26,4,2.7,ink);
        for(let a=-9;a<=9;a+=9) for(let b=-6;b<=6;b+=6)cv.circle(x+a,y+b,1.8,ink);
        for(const a of [-1,1]) {
            if(id==='monitor'||id==='dpf')cv.line(x+a*16,y,x+a*24,y,3,ink);
            else cv.arc(x+a*8,y,13,16,a>0?60:240,a>0?120:300,ink);
        }
    } else if(id==='wheels'){
        cv.arc(x,y,16,19,0,360,ink);
        cv.circle(x,y,4,ink);
        for(let i=0;i<5;i++){
            const a=i*Math.PI*.4;
            cv.line(x,y,x+16*Math.sin(a),y-16*Math.cos(a),2.6,ink);
        }
    } else if(id==='batteries'){
        cv.strokeRoundRect(x-19,y-12,35,24,3,2.8,ink);
        cv.fillRect(x+18,y-5,4,10,ink);
        for(let n=-11;n<=7;n+=9)cv.fillRect(x+n,y-7,3,14,ink);
    } else if(id==='weather'){
        cv.arc(x,y,16,19,0,360,ink);
        cv.line(x-18,y,x+18,y,2.5,ink);
        for(const a of [-1,1]){
            cv.polyline([[x,y-18],[x+a*7,y-10],[x+a*9,y],[x+a*7,y+10],[x,y+18]],2.5,ink);
            cv.polyline([[x-14,y+a*12],[x,y+a*9],[x+14,y+a*12]],2.5,ink);
        }
    } else if(id==='logs'){
        cv.polyline([[x-12,y-5],[x,y-17],[x+12,y-5]],3,ink);
        cv.line(x,y-16,x,y+7,3,ink);
        cv.polyline([[x-17,y+3],[x-17,y+16],[x+17,y+16],[x+17,y+3]],3,ink);
    } else if(id==='climate'){
        cv.circle(x,y,4,ink);
        for(let i=0;i<5;i++){
            const a=i*Math.PI*.4;
            const pt=(r,b)=>[x+r*Math.cos(a+b),y+r*Math.sin(a+b)];
            cv.quad([pt(6,0),pt(17,-.37),pt(22,.24),pt(13,.75)],ink);
        }
    } else if(id==='screens'){
        for(const dx of [-12,12]){
            cv.strokeRoundRect(x+dx-10,y-12,20,20,2,2.6,ink);
            cv.line(x+dx-8,y+14,x+dx+8,y+14,2.6,ink);
        }
    } else if(id==='shades'){
        cv.polyline([[x-22,y+14],[x-12,y-14],[x+18,y-14],[x+20,y+14],[x-22,y+14]],2.8,ink);
        for(let n=-1;n<=1;n++)cv.line(x-9-n*2,y+n*6,x+12,y+n*6,2.4,ink);
    } else if(id==='lighting'){
        cv.polyline([[x-15,y-14],[x+15,y-14],[x+21,y+2],[x-21,y+2],[x-15,y-14]],2.7,ink);
        for(let i=-1;i<=1;i++)cv.line(x+i*10,y+8,x+i*15,y+18,2.7,ink);
    } else if (id === 'home') {
        arrow(cv,x,y,'left',T.orange,15);
    } else if (id === 'status' || id === 'gong') {
        cv.strokeRoundRect(x-13, y-24, 26, 48, 7, 3, ink);
        [-13,0,13].forEach(d => cv.circle(x, y+d, 4, ink));
    } else if (id === 'display' || id === 'layout') {
        cv.arc(x, y+5, 20, 23, -113, 113, ink, {round:true});
        cv.line(x-19, y+15, x+19, y+15, 3, ink);
        cv.line(x, y+5, x+10, y-6, 3, ink);
        cv.circle(x, y+5, 4, ink);
    } else if (id === 'night') {
        cv.arc(x, y, 17, 20, 113, 337, ink, {round:true});
        cv.arc(x+10, y-10, 17, 20, 157, 293, ink, {round:true});
        cv.line(x+10,y-19,x+10,y-9,3,ink);
        cv.line(x+5,y-14,x+15,y-14,3,ink);
    } else if (id === 'rear' || id === 'seats') {
        cv.roundRect(x+4, y-24, 15, 11, 4, ink);
        cv.polyline([[x+19,y-6],[x+13,y+15],[x-17,y+15]], 4, ink);
        cv.polyline([[x+9,y-6],[x+5,y+6],[x-12,y+6],[x-21,y+21]], 6, ink);
    } else {
        cv.arc(x, y+2, 18, 22, 38, 322, ink, {round:true});
        cv.line(x, y-22, x, y+2, 4, ink);
    }
}

// The iDrive header, status icons and physical back affordance belong to the
// host. The surfaces below continue its horizontal ruled lines into the app.
function panel(cv, x, y, w, h) {
    cv.gradientRect(x,y,w,h,[[0,'#1c1e22'],[0.48,'#292b2e'],[1,'#2d2e31']]);
    cv.rampRect(x,y,w,h,0,['#03040522','#15161a00','#0a0c1022']);
}
function rule(cv, x, y, w) {
    cv.rampRect(x,y,w,1,0,['#a7acb22b','#a7acb2ae','#e1e4e797','#969da534']);
}
function divider(cv,x,y,h) {
    cv.gradientRect(x-1,y,2,h,[[0,'#d7dcdf'],[0.52,'#808489'],[1,'#484b51']]);
    cv.fillRect(x+1,y,2,h,'#03050780');
}
function highlight(cv,x,y,w,h) {
    cv.gradientRect(x,y,w,h,[[0,'#623222'],[0.12,'#462720'],[0.85,'#552b24'],[1,'#733022']]);
    cv.rampRect(x,y,w,h,0,['#7d2c1728','#cd36142c','#48161130']);
    const edge=['#b43d18','#ff7640','#ff591e','#c44423'];
    cv.rampRect(x,y,w,2,0,edge);
    cv.rampRect(x,y+h-3,w,3,0,edge);
}
function keyFace(cv,x,y,w,h,on) {
    if (on) return highlight(cv,x,y,w,h);
    cv.gradientRect(x,y,w,h,[[0,'#25272a'],[1,'#17191d']]);
    rule(cv,x,y,w);
    cv.fillRect(x,y+h-1,w,1,'#414349');
}
function check(cv,x,y,on) {
    cv.strokeRoundRect(x-14,y-14,28,28,1,2.4,'#e1e3e5');
    if(on) cv.polyline([[x-8,y-2],[x-1,y+6],[x+19,y-15]],4,T.orange);
}
function arrow(cv,x,y,dir,ink,size) {
    const n = size || 12, v = dir==='up' || dir==='down';
    const a = (dir==='up' || dir==='left' ? -1 : 1)*n*0.49;
    cv.polyline(v ? [[x-n,y-a],[x,y+a],[x+n,y-a]] : [[x-a,y-n],[x+a,y],[x-a,y+n]],3.5,ink || T.text);
}

function studio(cv,x,y,w,h) {
    // Stay almost black near the upper text. Use a single horizon behind
    // the object; no full-frame bitmap or blur on the embedded renderer.
    const floor=y+Math.round(h*0.76);
    cv.gradientRect(x,y,w,h,[[0,T.bg],[0.44,'#101318'],[0.75,'#242a30'],[0.78,'#191c20'],[1,T.bg]]);
    for (let i=1;i<9;i++) {
        const yy = y+Math.floor(h*(.16+.061*i));
        for (let k=-8;k<=8;k++) {
            cv.fillRect(x+Math.floor(w*(.5+k/18)),yy,2,2,i>3?'#acbdce46':'#bbc4cb24');
        }
    }
    cv.rampRect(x,floor,w,1,0,['#70768000','#a9b5c280','#70768000']);
    cv.rampRect(x,y,w,h,0,['#0b0d10ee','#0b0d1022','#0b0d1000','#0b0d1022','#0b0d10ee']);
}

function menu(cv, current, select) {
    // Compressed navigation stays dark so controller focus reads in the
    // adjacent list. Its marker is a lit fin at the edge, not a second focus.
    cv.gradientRect(0,0,346,520,[[0,'#191b20'],[0.4,'#101216'],[1,'#0b0c0e']]);
    tabs.forEach(([id,label,key],i)=>{
        const h=520/tabs.length, y=i*h, on=current===id;
        if(on) {
            cv.rampRect(0,y,345,h,0,['#220f0800','#4a241781','#8c391c90']);
            cv.quad([[336,y+12],[346,y+3],[346,y+h-3],[336,y+h-12]],T.orange);
            cv.rampRect(294,y+13,42,h-26,0,['#ff4e0400','#ff571124']);
            cv.fillRect(343,y+7,2,h-14,'#ffb083');
        }
        if(i) cv.rampRect(7,y,331,1,0,['#36383800','#4b4d51','#353538']);
        tabIcon(cv,id,50,y+h/2,on ? T.orange : '#b7bdc3');
        fit(cv,label,91,y+h/2+11,34,237,id==='home'?T.orange:on ? T.text : '#d8dadd');
        if(cv.own) cv.target(3,y+1,340,h-2,()=>select(id),key,2);
    });
    cv.fillRect(345,0,1,520,'#47474a');
}

function fit(cv,text,x,y,size,width,ink,opts) {
    const w=cv.textWidth(text,size,opts);
    const px=w>width ? Math.floor(size*width/w) : size;
    cv.text(text,x,y,px,ink,opts);
}

function lines(cv, text, x, y, size, width, ink) {
    let line = '';
    for (const word of text.split(/\s+/)) {
        const next = line ? line + ' ' + word : word;
        if (line && cv.textWidth(next, size) > width) {
            cv.text(line, x, y, size, ink);
            line = word;
            y += size + 6;
        } else line = next;
    }
    cv.text(line, x, y, size, ink);
}

function segments(cv, x, y, w, h, labels, selected, pick, key) {
    const step = w / labels.length;
    cv.gradientRect(x, y, w, h, [[0,'#2a2d32'],[1,'#15171a']]);
    labels.forEach((label,i) => {
        const left = x + i*step;
        if (selected === i) highlight(cv, left, y, step, h);
        else if (i > 0 && selected !== i-1) cv.fillRect(left,y+12,1,h-24,'#59616a');
        cv.text(label, left+step/2, y+h/2+11, 32, selected === i ? T.text : '#ced4db', MID);
        if (cv.own && pick) cv.target(left, y, step, h, () => pick(i), key(i), 2);
    });
}

module.exports = Object.assign({ fit, panel, rule, divider, keyFace, check, arrow, studio, T, MID, RIGHT, tabIcon, menu, highlight, lines, segments }, require('./illustrations'));
