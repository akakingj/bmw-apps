'use strict';

// The HMI supplies the title and system bar. Keep navigation fixed below them.
const T = {
    bg: '#0b0d10', text: '#f5f6f7', dim: '#b3bbc4', line: '#424850',
    orange: '#ff7946', green: '#68e6a3', amber: '#ffbc68', red: '#ff7765'
};
const MID = {align:'center'}, RIGHT = {align:'right'};
const tabs = [
    ['status', 'Green light', 'STATUS'],
    ['display', 'Display', 'DISPLAY'],
    ['rear', 'Rear control', 'REAR'],
    ['power', 'Vehicle power', 'POWER']
];

function tabIcon(cv, id, x, y, ink) {
    if (id === 'status') {
        cv.strokeRoundRect(x-13, y-24, 26, 48, 7, 3, ink);
        [-13,0,13].forEach(d => cv.circle(x, y+d, 4, ink));
    } else if (id === 'display') {
        cv.arc(x, y+5, 20, 23, -113, 113, ink, {round:true});
        cv.line(x-19, y+15, x+19, y+15, 3, ink);
        cv.line(x, y+5, x+10, y-6, 3, ink);
        cv.circle(x, y+5, 4, ink);
    } else if (id === 'rear') {
        cv.roundRect(x+4, y-24, 15, 11, 4, ink);
        cv.polyline([[x+19,y-6],[x+13,y+15],[x-17,y+15]], 4, ink);
        cv.polyline([[x+9,y-6],[x+5,y+6],[x-12,y+6],[x-21,y+21]], 6, ink);
    } else {
        cv.arc(x, y+2, 18, 22, 38, 322, ink, {round:true});
        cv.line(x, y-22, x, y+2, 4, ink);
    }
}

function highlight(cv, x, y, w, h) {
    cv.gradientRect(x, y, w, h, [[0,'#2d1d1b'],[0.8,'#593024'],[1,'#723522']]);
    cv.rampRect(x, y, w, h, 0, ['#10080600','#160e0a20','#12090996']);
    cv.rampRect(x, y + h-3, w, 3, 0, ['#f74e1c','#ff9261','#d23c1c']);
}

function menu(cv, current, select) {
    cv.gradientRect(0, 0, 356, 520, [[0,'#21242a'],[1,'#101114']]);
    cv.fillRect(356, 0, 2, 520, '#464a51');
    tabs.forEach(([id, label, key], i) => {
        const y = 20 + i*120, on = current === id;
        if (on) highlight(cv, 0, y, 356, 120);
        else if (i !== 0 && current !== tabs[i-1][0]) cv.fillRect(24, y, 303, 1, T.line);
        tabIcon(cv, id, 51, y+60, on ? T.orange : T.dim);
        cv.text(label, 99, y+72, 36, on ? T.text : '#cdd2d7');
        if (cv.own) cv.target(3, y, 348, 120, () => select(id), key, 2);
    });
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

function action(cv, x, w, label, key, fn, primary) {
    const y = 400, h = 88;
    cv.gradientRect(x, y, w, h, primary
        ? [[0, '#a63b1c'],[1, '#652112']]
        : [[0, '#363a40'],[1, '#1b1e23']]);
    cv.fillRect(x, y, w, 2, primary ? '#ffa072' : '#636970');
    cv.fillRect(x, y+h-3, w, 3, primary ? '#ff6735' : '#535861');
    if (key === 'TEST') {
        const p = x+w/2-101;
        cv.quad([[p,429],[p+23,444],[p,459],[p,444]], T.text);
    }
    cv.text(label, x+w/2+(key === 'TEST' ? 18 : 0), 456, 35, T.text, MID);
    if (cv.own && fn) cv.target(x, y, w, h, fn, key, 2);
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

// A dim perspective road behind the illustrations. Deliberately static, including
// the lamp: it describes a saved profile, not a live traffic signal.
function road(cv) {
    const x = 1325;
    cv.rampRect(x-274, 141, 548, 1, 0, ['#252a3000','#55616c','#252a3000']);
    for (const side of [-1,1]) {
        const dx = n => x + side*n;
        cv.quad([[dx(24),142],[dx(71),142],[dx(272),245],[dx(93),245]], '#15191e');
        cv.quad([[dx(64),142],[dx(66),142],[dx(272),245],[dx(259),245]], '#48515b');
        for (let i=1;i<=4;i++) {
            const d = 6*i*i;
            cv.quad([[dx(32+d),142+d],[dx(33+1.07*d),142+d],
                [dx(33+1.07*d-3*i),142+d-3*i],[dx(32+d-3*i),142+d-3*i]], '#717982');
        }
    }
    cv.gradientRect(x-274, 142, 548, 104, [[0,'#0b0d1000'],[0.6,'#0b0d1040'],[1,'#0b0d10']]);
}

function signal(cv, on) {
    road(cv);
    const x = 1325;
    cv.rampRect(x-8,181,16,56,1,['#191b1d','#72808a','#202429','#0b0c0d']);
    cv.rampRect(x-35,17,70,179,12,['#58616a','#13171b','#0c0d0e','#293039']);
    cv.strokeRoundRect(x-35,17,70,179,12,2,'#747f88');
    cv.roundRect(x-30,20,60,172,10,'#090a0d');

    [51,106,161].forEach((y,i) => {
        const active = on && i === 2;
        cv.circle(x,y,25,'#1c2026');
        cv.arc(x,y,24,25,-75,75,'#879099');
        cv.circle(x,y+1,22,'#06070a');
        cv.circle(x,y+1,19,['#421d1c','#392a1b',active ? '#03dd86' : '#103629'][i]);
        if (active) {
            for (let r=70;r>=22;r-=6) cv.circle(x,y,r,'#05f69109');
            cv.circle(x,y+1,16,'#70ffb3');
        }
        for (let a=-16;a<=16;a+=4) for (let b=-16;b<=16;b+=4) {
            if (a*a+b*b<=300) cv.circle(x+a,y+b+1,1.2,active ? '#d9ffea' : '#ffffff16');
        }
    });
    cv.gradientRect(x-18,204,36,35,[[0,'#0b0d1000'],[1,T.bg]]);
}

module.exports = { T, MID, RIGHT, tabIcon, menu, highlight, lines, segments, action, signal, road };
