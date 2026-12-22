'use strict';

// The 740Ld driver view is static artwork. The screen title, controls and
// status text are native canvas elements; the illustration has no readings.
const art = require('./kit/artwork').open(__dirname, 'night', 0x435b000);
const BG = '#060d18', BLUE = '#8fc5ff', WHITE = '#f2f5fc';

function moon(cv, x, y) {
    cv.arc(x, y, 14, 16, 113, 337, BLUE, {round:true});
    cv.arc(x+8, y-8, 14, 16, 157, 293, BLUE, {round:true});
    for (const [dx,dy,r] of [[9,-11,4],[16,-4,2]]) {
        cv.line(x+dx-r, y+dy, x+dx+r, y+dy, 2, BLUE);
        cv.line(x+dx, y+dy-r, x+dx, y+dy+r, 2, BLUE);
    }
}

function button(cv, x, y, w, label, kind, focus) {
    const primary = kind === 'activate', h = primary ? 82 : 72;
    const cx = x+w/2, cy = y+h/2;
    const ink = primary || focus ? WHITE : '#add2fa';
    if (primary || focus) {
        cv.gradientRect(x, y, w, h, [[0,focus ? '#3d709f' : '#2c5582'],[1,'#122941']]);
        cv.strokeRoundRect(x+1,y+1,w-2,h-2,4,focus ? 3 : 2,focus ? WHITE : '#9dccfc');
    }
    const size = primary ? 36 : 30;
    const px = Math.min(size, Math.floor((w-(primary ? 85 : 46))*size / Math.max(1,cv.textWidth(label,size))));
    const width = cv.textWidth(label,px);
    if (primary) {
        const ix = cx-width/2-9;
        cv.arc(ix,cy+1,12,15,37,323,ink,{round:true});
        cv.line(ix,cy-15,ix,cy+1,3,ink);
        cv.text(label,cx+24,cy+12,px,ink,{align:'center'});
    } else {
        const dir = kind === 'back' ? -1 : 1, ix = cx+dir*(width/2+6);
        cv.text(label,cx-dir*13,cy+10,px,ink,{align:'center'});
        cv.polyline([[ix,cy-8],[ix+dir*8,cy],[ix,cy+8]],3,ink);
    }
    return [x,y,w,h];
}

function draw(cv, model, activate, shortcut, back) {
    cv.fillRect(0,0,1600,520,BG);
    art(cv,'driver',640,0);
    moon(cv,86,67);
    cv.text('BMW 740Ld',120,76,23,BLUE,{font:'bold',spacing:4,literal:true});
    cv.text('Night Panel',68,181,88,WHITE);
    const lines = model.lines || [];
    const size = Math.min(34,...lines.map(s=>Math.floor(565*34/Math.max(1,cv.textWidth(s,34)))));
    lines.slice(0,2).forEach((line,i)=>cv.text(line,70,242+i*42,size,'#c0ccdc'));
    const primary = button(cv,70,330,390,model.label || 'Activate','activate',model.focus === 'activate');
    const secondary = button(cv,70,424,back ? 200 : 390,'Shortcut','shortcut',model.focus === 'shortcut');
    const previous = back && button(cv,292,424,168,'Back','back',model.focus === 'back');
    if (model.values) {
        const height=92+model.values.length*54, top=(520-height)/2;
        cv.roundRect(666,top,877,height,9,'#06101ef5');
        cv.fillRect(666,top+7,4,height-14,'#72b7fd');
        cv.text(model.heading,704,top+51,35,BLUE);
        model.values.forEach(([label,value],i)=>{
            const y=top+105+i*54;
            cv.line(704,y-39,1506,y-39,1,'#24394d');
            cv.text(label,704,y,30,WHITE);
            const ok=['Ready','Minimum','Scene at zero','Map hidden','Off'].includes(value);
            const dim=['Checking…','Via Ambient Config','At minimum','Already off','BMW colours'].includes(value);
            const px=Math.min(30,Math.floor(455*30/Math.max(1,cv.textWidth(value,30))));
            cv.text(value,1505,y,px,ok ? '#83dfc8' : dim ? '#b5cce4' : '#f5bc77',{align:'right'});
        });
    }
    if (cv.own) {
        if (activate) cv.target(...primary,activate,'NIGHT:activate',2);
        if (shortcut) cv.target(...secondary,shortcut,'NIGHT:shortcut',2);
        if (back) cv.target(...previous,back,'NIGHT:back',2);
    }
}

function drawShortcut(cv, opted, toggle, back, disconnect) {
    cv.fillRect(0,0,1600,520,BG);
    art(cv,'driver',640,0);
    cv.rampRect(640,0,960,520,0,[BG,'#060d18b0','#060d1840']);
    moon(cv,86,52);
    cv.text('NIGHT PANEL',120,60,23,BLUE,{font:'bold',spacing:4});
    cv.text('Favorite shortcut',68,136,66,WHITE);
    const steps = ['Enable the shortcut below.', 'In iDrive Apps, highlight Cockpit Tools.',
        'Hold an unused favorite button (1–8)'];
    steps.forEach((s,i)=>{
        const y = 201+60*i;
        cv.circle(89,y-10,19,'#193352');
        cv.text(String(i+1),89,y-1,24,BLUE,{align:'center',font:'bold'});
        cv.text(s,128,y,34,WHITE);
    });
    cv.text('until iDrive confirms.',128,361,34,WHITE);

    cv.roundRect(874,145,655,232,8,'#050e1be6');
    cv.fillRect(874,149,3,224,'#72b7fd');
    cv.text('On supported cars',912,197,35,BLUE);
    cv.text('Any saved Cockpit Tools favorite',912,249,32,WHITE);
    cv.text('toggles Night Panel.',912,288,32,WHITE);
    cv.text('The app tile still opens Cockpit Tools.',912,345,30,'#c0ccdc');

    cv.gradientRect(70,404,420,82,[[0,'#2c5582'],[1,'#122941']]);
    cv.strokeRoundRect(71,405,418,80,4,2,'#9dccfc');
    cv.text('Shortcut',98,457,36,WHITE);
    cv.text(opted ? 'On' : 'Off',369,457,34,WHITE,{align:'right'});
    cv.roundRect(388,426,73,38,19,opted ? '#85c5ff' : '#68798b');
    cv.circle(opted ? 441 : 408,445,14,opted ? BG : WHITE);
    const previous = button(cv,520,409,175,'Back','back',false);
    if (disconnect) button(cv,1030,409,454,'Disconnect apps','shortcut',true);
    if (cv.own) {
        if (toggle) cv.target(70,404,420,82,toggle,'NIGHT:favorite',2);
        if (back) cv.target(...previous,back,'NIGHT:back',2);
        if (disconnect) cv.target(1030,409,454,72,disconnect,'NIGHT:disconnect',2);
    }
}

module.exports = { draw, drawShortcut };
