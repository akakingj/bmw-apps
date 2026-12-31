'use strict';

// The HMI supplies the title and system bar. Keep navigation fixed below them.
const T = {
    bg: '#081522', text: '#f2f8ff', dim: '#adc3d6', line: '#35536a',
    orange: '#85d6ff', green: '#8fd9ac', amber: '#ffbc68', red: '#ff7765'
};
const MID = {align:'center'}, RIGHT = {align:'right'};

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
    cv.gradientRect(x,y,w,h,[[0,'#102336'],[0.48,'#0f2030'],[1,'#091826']]);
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
    cv.gradientRect(x,y,w,h,[[0,'#12304b'],[1,'#19547a']]);
    cv.fillRect(x,y+h-3,w,3,T.orange);
}
function header(cv,title,labels,selected,pick,back,key) {
    const start=256,step=(1600-start)/labels.length;
    cv.gradientRect(0,0,1600,70,[[0,'#0e2031'],[1,'#081421']]);
    cv.fillRect(0,69,1600,1,T.line);
    arrow(cv,34,35,'left',T.orange,13);
    fit(cv,title,65,46,34,start-74,T.text);
    if(cv.own && back) cv.target(0,0,start,70,back,key+':home',2);
    labels.forEach((label,i)=>{
        const x=start+i*step, on=i===selected;
        if(on) highlight(cv,x,0,step,70);
        else cv.fillRect(x,15,1,40,T.line);
        fit(cv,label,x+step/2,46,31,step-16,on?T.text:T.dim,MID);
        if(cv.own && pick)cv.target(x,0,step,70,()=>pick(i),key+':'+i,2);
    });
}
function keyFace(cv,x,y,w,h,on) {
    if (on) return highlight(cv,x,y,w,h);
    cv.gradientRect(x,y,w,h,[[0,'#183047'],[1,'#0d1d2b']]);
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
    cv.rampRect(x,y,w,h,0,['#081522ee','#08152222','#08152200','#08152222','#081522ee']);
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
    cv.gradientRect(x, y, w, h, [[0,'#162b3c'],[1,'#0b1925']]);
    labels.forEach((label,i) => {
        const left = x + i*step;
        if (selected === i) highlight(cv, left, y, step, h);
        else if (i > 0 && selected !== i-1) cv.fillRect(left,y+12,1,h-24,'#59616a');
        fit(cv,label, left+step/2, y+h/2+11, 32,step-12, selected === i ? T.text : '#ced4db', MID);
        if (cv.own && pick) cv.target(left, y, step, h, () => pick(i), key(i), 2);
    });
}

module.exports = Object.assign({ header, fit, panel, rule, divider, keyFace, check, arrow, studio, T, MID, RIGHT, tabIcon, highlight, lines, segments }, require('./illustrations'));
