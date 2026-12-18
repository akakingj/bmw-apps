'use strict';

const path = require('path');
const {setImage} = require('./kit/record');
const {RearControl} = require('./rear-control');
const UI = require('./interface');
const {T, MID, RIGHT} = UI;
const {Canvas} = require('./kit/canvas');
const DOUBLE_TAP_MS = 500;
const pages = ['Rear control', 'Climate', 'Seats', 'Massage', 'Seat climate', 'Shades', 'Screens', 'Lighting'];
const programmes = ['Whole body','Back','Shoulders','Lumbar'];
const names = [null,'tc-seat-right','tc-seat-left','tc-massage','tc-rse','rear-cabin','tc-climate-left','tc-climate-right'];
const PARTS = [
    ['seat', 'Fore / aft', 'Forward', 'Backward', 'SEAT_ADJUSTMENT_HORIZONTAL_FRONT', 'SEAT_ADJUSTMENT_HORIZONTAL_BACK'],
    ['height', 'Height', 'Raise', 'Lower', 'SEAT_ADJUSTMENT_VERTICAL_UP', 'SEAT_ADJUSTMENT_VERTICAL_DOWN'],
    ['tilt', 'Cushion tilt', 'Tilt up', 'Tilt down', 'SEAT_ADJUSTMENT_TILT_UP', 'SEAT_ADJUSTMENT_TILT_DOWN'],
    ['back', 'Backrest', 'Upright', 'Recline', 'SEAT_ADJUSTMENT_BACKREST_ANGLE_FRONT', 'SEAT_ADJUSTMENT_BACKREST_ANGLE_BACK'],
    ['shoulder', 'Upper backrest', 'Forward', 'Backward', 'SEAT_ADJUSTMENT_BACKREST_HEAD_TO_FRONT', 'SEAT_ADJUSTMENT_BACKREST_HEAD_TO_BACK'],
    ['depth', 'Thigh support', 'Extend', 'Retract', 'SEAT_ADJUSTMENT_DEPTH_ENLARGE', 'SEAT_ADJUSTMENT_DEPTH_REDUCE'],
    ['head', 'Head restraint', 'Raise', 'Lower', 'SEAT_ADJUSTMENT_HEADREST_UP', 'SEAT_ADJUSTMENT_HEADREST_DOWN'],
    ['lumbar', 'Lumbar', 'Up / down', 'Firm / soft', null, null],
    ['foot', 'Footrest', 'Extend', 'Retract', 'SEAT_ADJUSTMENT_FOOTREST_SWING_OUT', 'SEAT_ADJUSTMENT_FOOTREST_RETRACT'],
    ['front', 'Front passenger', 'Forward', 'Backward', 'SEAT_ADJUSTMENT_HORIZONTAL_FRONT', 'SEAT_ADJUSTMENT_HORIZONTAL_BACK']
];
let pack;

// Centre and full height for each illustration, including reflections.
// The rear cabin is a full-frame render; the seat assets have transparent margins.
const framing = [null,[183,274,383],[246,274,383],[225,93,136],[129,128,203],
    [388,221,442],[68,101,211],[103,101,211]];
const stages = {};
function studioArt(cv, index, x, y, w, h) {
    const [cx,cy,height] = framing[index];
    const width = Math.round(height*w/h);
    const key = index+':'+width;
    if (!(key in stages)) {
        stages[key] = null;
        try {
            if (!pack) pack = require('./kit/pack').open(path.join(__dirname,'rear-art'));
            const im = pack.json(names[index]+'.json');
            const data = Buffer.from(im.rgba,'base64');
            if (data.length === im.w*im.h*4) {
                // drawImage on the HMI fallback is opaque. Composite once, at
                // source resolution, to avoid a dark rectangle around the art.
                const layer = new Canvas(width,height);
                UI.studio(layer,0,0,width,height);
                layer.blit({w:im.w,h:im.h,d:data},width/2-cx,height/2-cy);
                // The kit shares its image registry across renderers, including
                // the fallback. Different navigation orders must not swap seats.
                const id = 0x4354100 + index*2048 + width;
                setImage(id,width,height,Buffer.from(layer.d));
                stages[key] = id;
            }
        } catch (_) {}
    }
    if (!stages[key]) {
        UI.studio(cv,x,y,w,h);
        return false;
    }
    cv.image(stages[key],x,y,w,h);
    return true;
}

function fan(cv,x,y,ink) {
    for(let i=0;i<3;i++) {
        const a=i*2*Math.PI/3, c=Math.cos(a), s=Math.sin(a);
        const blade=(u,v)=>[x+u*c-v*s,y+u*s+v*c];
        cv.quad([blade(-3,-4),blade(0,-18),blade(13,-11),blade(1,-2)],ink);
        const tip=blade(6,-14);
        cv.circle(tip[0],tip[1],7.8,ink);
    }
    cv.circle(x,y,5.5,ink);
    cv.circle(x,y,2.4,T.bg);
}
function heat(cv,x,y,ink) {
    for(let i=-1;i<=1;i++) {
        const p=x+i*14;
        cv.polyline([[p,y+17],[p+2,y+13],[p+2,y+6],[p-2,y-5],[p-2,y-15]],3,ink);
        UI.arrow(cv,p-2,y-14,'up',ink,5);
    }
    cv.line(x-24,y+22,x+24,y+22,3,ink);
}

function createRearPage(ctx, visible, redraw) {
    let page = 0, selected = 0, part = 0, side = 'right';
    let actions = [], holds = [], hold = null, active = false;
    let message = '', error = false, hint = '', generation = 0;
    let lounge = null, ignoreSeatTapsUntil = 0;
    const rear = new RearControl(ctx.signals, ctx.log, () => { if (active) redraw(); });
    const usable = () => active && visible();
    function report(err) {
        message = String(err.message || err).replace(/_/g,' ').slice(0,94);
        error = true;
        redraw();
    }
    async function run(label, fn, useReply) {
        if (!usable()) return;
        const ticket = ++generation;
        message = label + '...';
        error = false;
        redraw();
        try {
            const reply = await fn();
            if (ticket === generation) message = useReply && typeof reply === 'string' && reply ? reply : label + ' requested';
        } catch (e) {
            if (ticket === generation) report(e);
        } finally { redraw(); }
    }
    function clear() {
        generation++;
        actions = [];
        holds = [];
        hold = null;
        // A second tap on a dismissed prompt must not press a seat control below it.
        if (lounge) ignoreSeatTapsUntil = Date.now()+DOUBLE_TAP_MS;
        lounge = null;
        message = '';
        selected = 0;
        redraw();
    }
    function setActive(on) {
        if (on === active) return;
        active = on;
        clear();
        rear.setActive(on).catch(report);
    }
    function reset() {
        setActive(false);
        page = 0;
        part = 0;
    }
    function stop() {
        hold = null;
        return run('Seat stop', () => rear.stopSeatMovement());
    }
    function navigate(index) {
        if (!usable() || index < 0 || index >= pages.length) return;
        if (page === 2) rear.stopSeatMovement().catch(report);
        if (page === 7) rear.cancelLighting();
        clear();
        page = index;
        part = 0;
    }

    // Use individual canvas targets on the touch/rotary renderer. On BMW's
    // fallback bar the same actions can be stepped through and selected.
    function target(cv, id, x, y, w, h, fn) {
        const captured = actions;
        const fire = () => {
            if (!usable() || captured !== actions) return;
            if (page === 2 && Date.now() < ignoreSeatTapsUntil && id !== 'stop' && !id.startsWith('page')) return;
            return fn();
        };
        if (cv.own) cv.target(x,y,w,h,fire,'REAR:'+id,2);
        else {
            if (selected === actions.length) cv.strokeRoundRect(x+1,y+1,w-2,h-2,2,3,T.text);
            actions.push(fire);
        }
    }
    function key(cv, id, x, y, w, h, label, fn, on, ink, arrow) {
        UI.keyFace(cv,x,y,w,h,on);
        const pad=arrow?35:0;
        const size = Math.min(31, Math.floor(31*(w-pad-14)/cv.textWidth(label,31)));
        const left=arrow==='left'||arrow==='up';
        cv.text(label,x+(w+(left?pad:-pad))/2,y+h/2+size*0.34,size,ink || T.text,MID);
        if (arrow) UI.arrow(cv,x+(left?24:w-24),y+h/2,arrow,ink || T.text,10);
        target(cv,id,x,y,w,h,fn);
    }
    function split(cv,x) {
        UI.panel(cv,0,76,x,444);
        UI.divider(cv,x,76,444);
    }
    function segment(cv,id,x,y,w,h,label,fn,on) {
        if(on) UI.highlight(cv,x,y,w,h);
        else {
            UI.rule(cv,x,y,w);
            UI.rule(cv,x,y+h-1,w);
            cv.fillRect(x,y+14,1,h-28,'#939aa481');
        }
        cv.text(label,x+w/2,y+h/2+11,32,T.text,MID);
        target(cv,id,x,y,w,h,fn);
    }
    function chooseSide(cv, x, y, w) {
        ['left','right'].forEach((who,i) => {
            key(cv,who,x+i*w/2,y,w/2,66,i?'Right rear':'Left rear',() => {
                if (side === who) return;
                navigate(page);
                side = who;
            },side === who);
        });
    }
    function overview(cv) {
        UI.panel(cv,346,0,609,520);
        const row=520/(pages.length-1);
        for(let i=1;i<pages.length;i++) {
            const y=Math.round((i-1)*row);
            if(i>1) UI.rule(cv,358,y,582);
            cv.text(i===6?'Rear screens':pages[i],386,y+49,34,T.text);
            UI.arrow(cv,905,y+37,'right',T.dim,11);
            target(cv,'page'+i,348,y,604,Math.round(i*row)-y,()=>navigate(i));
        }
        cv.text('Rear seat adjustment',993,63,38,T.text);
        cv.text('Select a seat.',995,108,30,T.dim);
        ['left','right'].forEach((who,i)=>{
            const x=958+i*320;
            studioArt(cv,i?1:2,x,127,320,292);
            UI.rule(cv,x+15,428,290);
            cv.text(i?'Right rear':'Left rear',x+160,483,33,T.text,MID);
            target(cv,'seat-'+who,x,126,320,390,()=>{ side=who; navigate(2); });
        });
        UI.divider(cv,955,0,520);
    }

    function climate(cv,s) {
        const c = s.climate;
        split(cv,802);
        cv.text('Rear climate control',32,130,34,T.text);
        [['On',c.on,()=>rear.climatePower(true)],['Off',c.on===false,()=>rear.climatePower(false)],
            ['Auto',c.auto,()=>rear.setClimateMode(true)],['Sync',c.sync,()=>rear.setClimateSync(!c.sync)]]
            .forEach(([label,on,fn],i) =>
                segment(cv,'mode'+i,32+184*i,153,184,80,label,()=>run('Rear climate: '+label,fn),on));
        fan(cv,54,282,T.text);
        cv.text('Rear blower',97,294,34,T.text);
        cv.text(c.auto?'Auto':String(c.blower || '--'),768,294,32,T.orange,RIGHT);
        for (let n=1;n<=9;n++) {
            const x=32+(n-1)*82, h=2+1.6*n;
            segment(cv,'blower'+n,x,315,82,84,String(n),()=>run('Blower '+n,()=>rear.setBlower(n)),!c.auto && c.blower===n);
            cv.fillRect(x+27,392-h,28,h,!c.auto && c.blower===n?T.orange:'#bfc4cd87');
        }
        cv.text('Sync follows the front climate settings.',32,449,27,T.dim);
        hint='Select a blower level for manual mode.';
        ['left','right'].forEach((who,i) => {
            const x = 806 + 396*i, value = c[who];
            const valid = Number.isFinite(value) && value>=16 && value<=32;
            studioArt(cv,6+i,x,136,396,187);
            if (c.on===false) cv.fillRect(x,136,396,187,'#0b0d10bb');
            cv.text(i?'Right rear':'Left rear',x+198,126,31,T.text,MID);
            cv.text(valid?value+'°C':'--',x+198,356,52,'#83deef',MID);
            const set = n => run('Rear temperature', () => rear.setClimateTemperature(who, n));
            const step = delta => valid ? set(value+delta) : report('Waiting for the rear temperature. Select 22°C to set it directly.');
            key(cv,who+'-',x+24,385,106,78,'-',() => step(-1));
            key(cv,who+'22',x+131,385,134,78,'Set 22°C',() => set(22),value===22);
            key(cv,who+'+',x+266,385,106,78,'+',() => step(1));
        });
    }

    function massage(cv,s) {
        const st = s[side];
        split(cv,930);
        chooseSide(cv,0,77,928);
        cv.text('Programme',31,196,30,T.dim);
        cv.text('Intensity',560,196,30,T.dim);
        UI.divider(cv,515,177,279);
        programmes.forEach((name,i) => {
            const y=212+63*i, active=st.program===i+1 && !!st.massage;
            if (active) UI.highlight(cv,0,y,513,63);
            else UI.rule(cv,25,y,468);
            UI.check(cv,55,y+31,active);
            cv.text(name,99,y+42,32,T.text);
            target(cv,'program'+i,0,y,513,63,()=>run(name,()=>rear.setMassage(side,st.massage || 1,i+1)));
            if (st.massage===i) UI.highlight(cv,519,y,409,63);
            else UI.rule(cv,546,y,352);
            cv.text(i?'Level '+i:'Off',560,y+42,32,T.text);
            target(cv,'intensity'+i,519,y,409,63,()=>run('Massage',()=>rear.setMassage(side,i,st.program || 1)));
        });
        studioArt(cv,3,934,77,666,347);
        const current = st.massage && programmes[st.program-1];
        if(current) cv.text(current,1267,451,32,T.text,MID);
    }

    function seatClimate(cv,s) {
        const st = s[side];
        split(cv,930);
        chooseSide(cv,0,77,928);
        ['heat','vent'].forEach((kind,row)=>{
            const y = 181 + row*156, name = row?'Ventilation':'Heating';
            if (row) fan(cv,62,y+45,st.vent?'#83deef':T.dim);
            else heat(cv,62,y+45,st.heat?T.orange:T.dim);
            cv.text(name,107,y+57,34,T.text);
            [0,1,2,3].forEach(n => segment(cv,kind+n,294+150*n,y+1,150,90,n?String(n):'Off',
                ()=>run(name,()=>rear.setSeatClimate(side,kind,n)),st[kind]===n));
        });
        studioArt(cv,side==='left'?2:1,934,77,666,442);
    }

    function cabin(cv) {
        split(cv,820);
        studioArt(cv,5,824,77,776,442);
    }

    function shades(cv,s) {
        cabin(cv);
        cv.text('Window shades',32,124,34,T.text);
        UI.rule(cv,32,140,756);
        ['Left door','Rear blind','Right door'].forEach((name,i) => {
            const which = ['left','rear','right'][i];
            const x=32+i*252, cx=x+126;
            if(i) cv.fillRect(x,151,1,77,'#8e949c8a');
            const left=i===0?10:0, right=i===2?10:0;
            cv.polyline([[cx-24,186],[cx-24+left,156],[cx+24-right,156],[cx+24,186],[cx-24,186]],2.5,T.text);
            for (let j=0;j<3;j++) cv.line(cx-11,164+j*7,cx+11,164+j*7,2,T.orange);
            cv.text(name,cx,224,31,T.text,MID);
            target(cv,which,x,141,252,99,()=>run(name,()=>rear.shade(which,'toggle')));
        });
        ['Open all','Close all'].forEach((name,i)=>key(cv,'all'+i,32+i*380,242,376,70,name,
            ()=>run(name,()=>rear.shade('all',i?'close':'open'))));
        cv.text('Panoramic roof shades',32,362,34,T.text);
        ['front','rear'].forEach((which,i)=>{
            const x=32+i*380, label=i?'Rear shade':'Front shade';
            const position=s.shades[which+'Roof'];
            UI.keyFace(cv,x,379,376,76,false);
            cv.text(label,x+20,428,31,T.text);
            UI.fit(cv,position || '–',x+356,427,27,163,position==='Fault'?T.amber:T.dim,RIGHT);
            target(cv,which+'Roof',x,379,376,76,()=>run(label,()=>rear.roofShade(which),true));
        });
        hint='Tap a roof shade to operate it. A dash means the position is unknown.';
    }

    let lightLayout = '';
    function lighting(cv,s) {
        cabin(cv);
        const info=s.lighting;
        const roof=info.flexLight==='Online';
        const ambient=info.ambientLight==='Online' || info.comfort==='Online';
        const adjust=info.comfort==='Online' && info.interior===true && s.lights.ambient===true;
        const layout=[roof,ambient,adjust && info.brightness!=null,adjust && info.colour!=null].join(':');
        // If a provider appears or disappears, the rotary action list changes.
        if (lightLayout!==layout) {
            selected=0;
            lightLayout=layout;
        }
        function toggle(which,label,y) {
            const on=s.lights[which];
            cv.text(label,32,y+51,34,T.text);
            if (on==null) cv.text('No data',407,y+49,25,T.dim,RIGHT);
            [false,true].forEach((value,k)=>key(cv,which+(value?'On':'Off'),428+k*182,y,178,78,
                value?'On':'Off',()=>run(label+(value?' on':' off'),()=>rear.setLight(which,value),true),on===value));
        }
        function adjustment(name,label,y,format) {
            const n=info[name];
            cv.text(label,32,y+51,34,T.text);
            if (!adjust || n==null) {
                const off=s.lights.ambient===false;
                cv.text(off?'Lighting off':'Unavailable',768,y+50,29,T.dim,RIGHT);
                return;
            }
            cv.text(format(n),400,y+51,32,T.text,RIGHT);
            const captions=name==='colour'?['Previous','Next']:['Dimmer','Brighter'];
            captions.forEach((text,k)=>key(cv,name+k,428+k*182,y,178,78,text,
                ()=>run(label,()=>rear.changeAmbient(name,k?1:-1),true),false));
        }
        if (roof) {
            toggle('left','Left reading light',87);
            toggle('right','Right reading light',182);
            toggle('cabin','Interior lights',277);
            hint='Reading lights are in the rear. Interior and ambient lighting apply to the whole cabin.';
        } else {
            cv.text('Reading and interior lights',32,137,32,T.text);
            cv.text(info.flexLight==='Checking'?'Checking…':'Roof switches',768,137,30,T.dim,RIGHT);
            UI.rule(cv,25,172,770);
            adjustment('brightness','Brightness',182,n=>Math.round(n*100/254)+'%');
            adjustment('colour','Colour preset',277,n=>String(n));
            hint='Use the roof switches for reading and interior lights.';
        }
        if (ambient) toggle('ambient','Ambient lighting',372);
        else {
            cv.text('Ambient lighting',32,423,34,T.text);
            cv.text([info.ambientLight,info.comfort].includes('Checking')?'Checking…':'Unavailable',768,423,29,T.dim,RIGHT);
        }
        UI.rule(cv,25,362,770);
    }

    function screens(cv,s) {
        split(cv,1024);
        chooseSide(cv,0,77,482);
        UI.divider(cv,484,77,394);
        const screen=s.screens[side];
        const on=/USER_ON|FULL_ON|ENTERTAINMENT|WELCOME|ICONIC|^ON$/.test(String(screen || ''));
        studioArt(cv,4,1028,77,572,343);
        cv.text(!screen?'Status unavailable':on?'Display on':'Display off',1314,452,31,T.dim,MID);
        const b=Number.isFinite(s.screens.brightness)?s.screens.brightness:50;
        [true,false].forEach((v,i) => {
            const x=20+i*221;
            segment(cv,'screen'+i,x,168,221,81,v?'Power on':'Power off',()=>run('Screen power',
                ()=>rear.screenPower(side,v)),!!screen && on===v);
            segment(cv,'brightness'+i,x,362,221,82,i?'Brighter':'Dimmer',()=>run('Brightness',()=>rear.screenBrightness(b+(i?10:-10))));
        });
        key(cv,'focus',20,266,442,79,'Select '+side+' display',()=>run('Screen selection',
            ()=>rear.screenFocus(side)),String(s.screens.focus).toLowerCase().includes(side));
        const btn = (label,col,row,command) => {
            const x=514+160*col, y=105+84*row;
            const fire=()=>run(label,()=>rear.remote(row===3?'command':'direction',command || label.toUpperCase(),side));
            if(row===3) return segment(cv,'remote'+label,x,y+12,160,79,label,fire);
            UI.keyFace(cv,x,y,158,82,false);
            if (label==='OK') cv.text('OK',x+79,y+52,33,T.orange,MID);
            else UI.arrow(cv,x+79,y+40,label.toLowerCase(),T.text,16);
            target(cv,'remote'+label,x,y,158,82,fire);
        };
        btn('Up',1,0);
        btn('Left',0,1); btn('OK',1,1,'CENTER'); btn('Right',2,1);
        btn('Down',1,2);
        btn('Home',0,3); btn('Back',1,3); btn('Play',2,3);
    }

    function movement(cv, id, label, action, position, x, width) {
        const seat = side, y = 392, h = 70;
        const move = duration => run(label,()=>rear.moveSeat(seat,action,duration,position));
        const direction = {Forward:'left',Backward:'right',Raise:'up',Lower:'down','Tilt up':'up','Tilt down':'down',
            Upright:'up',Recline:'down',Extend:'left',Retract:'right',Up:'up',Down:'down'}[label];
        key(cv,id,x,y,width,h,label,()=>move(850),hold && hold.id===id,T.text,direction);
        if (cv.own) holds.push({x,y,w:width,h,id,down:()=>move(30000)});
    }
    function onTouch(phase,x,y) {
        if (!usable() || page!==2 || lounge) return false;
        const inside = h => x>=h.x && x<h.x+h.w && y>=h.y && y<h.y+h.h;
        if (hold) {
            if (phase!==2 || !inside(hold)) stop();
            return true;
        }
        if (phase!==1) return false;
        const hit = holds.find(inside);
        if (!hit) return false;
        if (Date.now() < ignoreSeatTapsUntil) return true;
        if (!rear.busy) {
            hold=hit;
            hit.down();
        }
        return true;
    }

    function showLounge(step, slot) {
        if (rear.busy) return report('Finish the current adjustment first.');
        clear();
        lounge = {step, slot, readyAt:Date.now()+DOUBLE_TAP_MS};
    }
    function loungeBack() {
        if (lounge.step === 'confirm') showLounge('pick');
        else clear();
    }
    function commitLounge() {
        if (!lounge || Date.now() < lounge.readyAt || rear.busy) return;
        const {step, slot} = lounge;
        clear(); // invalidate this screen's callbacks before any asynchronous work
        if (step === 'forget') {
            if (rear.state.loungeSlot !== slot) return report('Passenger memory changed. Check the return preset.');
            return run('Forget return', () => {
                rear.forgetLounge();
                return 'Return cancelled. Front passenger M'+slot+' is unchanged.';
            }, true);
        }
        if (rear.state.loungeSlot) return report('A return position is already saved.');
        return run('Lounge on', () => slot ? rear.loungeMode(true,slot) : rear.loungeMode(true), true);
    }
    function loungeOptions(cv) {
        const {step,slot} = lounge;
        const preset = 'M'+slot;
        const pick = step === 'pick', forget = step === 'forget';
        const heading = pick ? 'Front passenger memory' : forget ? 'Forget return to '+preset+'?' : 'Overwrite front passenger '+preset+'?';
        const detail = pick ? 'Save the seat position before it moves forward. Lounge off will return the seat to this position.' :
            forget ? 'Lounge off will no longer restore front passenger '+preset+'. The preset stays in the car.' :
            'The current front passenger seat position will replace the existing preset in '+preset+'. This cannot be undone.';

        split(cv,1096);
        studioArt(cv,1,1100,77,500,329);
        cv.text('Executive Lounge',1350,445,32,T.text,MID);
        cv.text(heading,34,152,42,pick ? T.text : T.amber);
        UI.lines(cv,detail,35,221,31,505,T.text);
        UI.lines(cv,pick ? 'Only choose a preset your car supports.' : forget ? 'No seats will move.' : 'Lounge starts after the position is saved.',
            35,392,28,508,T.dim);

        // Cancel is the first rotary target. The destructive action is never
        // under a slot button, even on a renderer that immediately repaints.
        key(cv,'loungeCancel',578,371,486,74,'Cancel',clear);
        if (pick) {
            cv.text('Choose a passenger preset',578,142,30,T.dim);
            for (let i=1;i<=3;i++) segment(cv,'loungeM'+i,578+(i-1)*162,161,162,83,'M'+i,()=>showLounge('confirm',i));
            key(cv,'loungeSkip',578,286,486,74,'Start without saving',commitLounge);
        } else {
            if (!forget) key(cv,'loungeBack',578,165,486,74,'Choose another preset',loungeBack);
            key(cv,forget?'loungeForget':'loungeConfirm',578,286,486,74,
                forget ? 'Forget return to '+preset : 'Overwrite '+preset+' and start',commitLounge,true);
        }
        if (!forget) hint = 'Keep the front passenger seat, right rear seat and footrest clear.';
    }

    function selectPart(i) {
        if (part===i) return;
        navigate(2);
        part=i;
    }

    // The tablet uses orange markers on the seat. A marker selects its
    // adjustment only; moving the seat still requires the separate controls.
    function seatMarkers(cv) {
        const parts = [[6,1412,109],[4,1390,170],[7,1364,231],
            [3,1440,233],[5,1232,288],[0,1350,311]];
        for(const [index,rightX,y] of parts) {
            const x=side==='right'?rightX:2*1344-rightX;
            const chosen=part===index || (index===0 && part===1) || (index===5 && part===2);
            if (!cv.own && !chosen) continue;
            const z=chosen?10:7;
            cv.roundRect(x-z-2,y-z-2,2*z+4,2*z+4,3,'#20120ccb');
            cv.roundRect(x-z,y-z,2*z,2*z,2,T.orange);
            cv.fillRect(x-z+3,y-z+3,2*z-6,2*z-6,chosen?'#fff5cd':'#9b2b11');
            if (chosen) {
                if (![1,2,6].includes(part)) {
                    UI.arrow(cv,x-24,y,'left',T.orange,8);
                    UI.arrow(cv,x+24,y,'right',T.orange,8);
                }
                if ([1,2,6,7].includes(part)) {
                    UI.arrow(cv,x,y-23,'up',T.orange,8);
                    UI.arrow(cv,x,y+23,'down',T.orange,8);
                }
            }
            if (cv.own) target(cv,'marker'+index,x-30,y-30,60,60,()=>selectPart(index));
        }
    }

    function seats(cv,s) {
        if (lounge) return loungeOptions(cv);
        const all = PARTS.slice(0,side==='right'?10:8);
        const row = all[part];
        split(cv,1084);
        UI.divider(cv,475,77,389);
        chooseSide(cv,0,77,474);
        segment(cv,'visibility',16,161,221,63,'Visibility',()=>run('Visibility',()=>rear.visibilityMode()));
        segment(cv,'reset',237,161,221,63,'Reset both',()=>run('Reset',()=>rear.resetRearSeats()));
        if (side==='right') {
            const slot = s.loungeSlot;
            segment(cv,'lounge0',16,225,221,65,slot?'Forget return...':'Lounge on',
                ()=>showLounge(slot?'forget':'pick',slot));
            segment(cv,'lounge1',237,225,221,65,slot?'Lounge off (M'+slot+')':'Lounge off',
                ()=>run('Lounge off',()=>rear.loungeMode(false),true));
        }
        if (side==='left') cv.text('Lounge is on the right rear seat.',30,264,27,T.dim);
        ['Recall','Save'].forEach((name,i)=>{
            const y=315+74*i;
            cv.text(name,30,y+46,30,T.text);
            for (let n=1;n<=3;n++) segment(cv,name+n,144+(n-1)*104,y,104,72,String(n),
                ()=>run(name+' memory '+n,()=>i?rear.storeSeatMemory(side,n):rear.recallSeatMemory(side,n)));
        });

        const art=studioArt(cv,side==='left'?2:1,1088,77,512,309);
        key(cv,'stop',1130,392,428,70,'Stop adjustment',stop,s.seatMotion.active,T.red);
        const rowHeight=side==='right'?59:73;
        all.forEach((v,i)=>{
            const x=479+i%2*302, y=78+rowHeight*Math.floor(i/2);
            if(part===i) UI.highlight(cv,x,y,302,rowHeight);
            else UI.rule(cv,x+15,y,272);
            if(i%2) cv.fillRect(x,y+12,1,rowHeight-24,'#85878c88');
            cv.text(v[1],x+27,y+rowHeight/2+10,30,T.text);
            if(part===i) UI.arrow(cv,x+276,y+rowHeight/2,'right',T.orange,9);
            target(cv,'part'+i,x,y,302,rowHeight,()=>selectPart(i));
        });
        if (art) seatMarkers(cv);
        if (row[0]==='lumbar') {
            ['Up','Down','Firmer','Softer'].forEach((label,i)=>movement(cv,'move'+i,label,
                'LUMBAR_'+['UP','DOWN','INFLATE','DEFLATE'][i],undefined,492+i*145,142));
        } else {
            for (let i=0;i<2;i++) movement(cv,'move'+i,row[2+i],row[4+i],
                row[0]==='front'?'FRONT_RIGHT':undefined,492+i*290,287);
        }
        const motion=s.seatMotion;
        hint = motion.active ? motion.label + (motion.step && motion.label!=='Manual adjustment' ? ': '+motion.step : '') :
            s.loungeSlot ? 'Lounge off restores front passenger M'+s.loungeSlot+'. Keep seats and footrest clear.' :
            side==='left' ? (cv.own ? 'Select a point on the seat, then hold a direction to adjust it.' :
                'Select an adjustment, then choose a direction to move the left rear seat.') :
            'Lounge off retracts the footrest and resets the right rear seat. No front passenger position saved.';
    }

    function render(cv) {
        actions = [];
        holds = [];
        hint = '';
        if (page === 0) return overview(cv);
        cv.gradientRect(0,0,1600,75,[[0,'#1b1e22'],[0.66,'#101114'],[1,'#0b0c0f']]);
        UI.rule(cv,0,74,1600);
        pages.forEach((name,i) => {
            const x = i===0 ? 0 : 270+(i-1)*190, width = i===0 ? 270 : 190;
            if (page===i) {
                cv.gradientRect(x,0,width,74,[[0,'#35171400'],[0.7,'#76261f7a'],[1,'#ba2519c8']]);
                cv.rampRect(x,70,width,5,0,['#ce2616','#ff7043','#fd341f','#c72218']);
            }
            if(i) cv.fillRect(x,15,1,44,'#70757d83');
            else UI.arrow(cv,31,37,'left',T.text);
            cv.text(name,x+width/2+(i?0:12),48,i?31:34,i?T.text:T.orange,MID);
            if (cv.own) target(cv,'page'+i,x,0,width,74,()=>navigate(i));
        });
        [overview,climate,seats,massage,seatClimate,shades,screens,lighting][page](cv,rear.state);
        let text = (page===2 && rear.state.seatMotion.active) ? hint : message || hint;
        if (text) {
            cv.gradientRect(0,470,1600,50,[[0,'#101114'],[1,T.bg]]);
            UI.rule(cv,14,470,1572);
            cv.text(text,30,503,25,lounge || (message && error) ? T.amber : T.dim);
        }
    }

    function native(action) {
        if (!usable()) return;
        if (action === 'back') return lounge ? loungeBack() : navigate(0);
        if (action === 'stop' && page===2) return lounge ? clear() : stop();
        if (!actions.length) return;
        if (action === 'change') return actions[selected] && actions[selected]();
        if (action === 'prev' || action === 'next') {
            selected=(selected+(action==='prev'?-1:1)+actions.length)%actions.length;
            redraw();
        }
    }
    return {render, native, onTouch, setActive, reset, section:()=>page};
}

module.exports={createRearPage};
