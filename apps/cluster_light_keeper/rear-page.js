'use strict';

const path = require('path');
const {setImage} = require('./kit/record');
const {RearControl} = require('./rear-control');
const UI = require('./interface');
const g12 = require('./g12');
const {T, MID, RIGHT} = UI;
const {Canvas,withAlpha} = require('./kit/canvas');
const DOUBLE_TAP_MS = 500;
// Keep existing deep-link numbers stable even though the screens now come last.
const tabs = ['Climate','Seats','Massage','Seat climate','Shades','Lights','Screens'];
const tabPages = [1,2,3,4,5,7,6];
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

function createRearPage(ctx, visible, redraw, home) {
    let page = 1, selected = 0, part = 0, side = 'right', seatView = 'adjust';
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
        page = 1;
        part = 0;
    }
    function stop() {
        hold = null;
        return run('Seat stop', () => rear.stopSeatMovement());
    }
    function open(index){ navigate(index || 1); }
    function navigate(index) {
        if (!usable() || !tabPages.includes(index)) return;
        if (page === 2) rear.stopSeatMovement().catch(report);
        if (page === 7) rear.cancelLighting();
        clear();
        page = index;
        seatView = 'adjust';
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
        const size = Math.min(31, Math.floor(31*(w-pad-14)/Math.max(1,cv.textWidth(label,31))));
        const left=arrow==='left'||arrow==='up';
        if (label) cv.text(label,x+(w+(left?pad:-pad))/2,y+h/2+size*0.34,size,ink || T.text,MID);
        if (arrow) UI.arrow(cv,x+(!label?w/2:left?24:w-24),y+h/2,arrow,ink || T.text,label?10:15);
        target(cv,id,x,y,w,h,fn);
    }
    function split(cv,x) {
        UI.panel(cv,0,70,x,450);
        UI.divider(cv,x,70,450);
    }
    function segment(cv,id,x,y,w,h,label,fn,on) {
        if(on) UI.highlight(cv,x,y,w,h);
        else {
            UI.rule(cv,x,y,w);
            UI.rule(cv,x,y+h-1,w);
            cv.fillRect(x,y+14,1,h-28,'#939aa481');
        }
        UI.fit(cv,label,x+w/2,y+h/2+11,32,w-16,T.text,MID);
        target(cv,id,x,y,w,h,fn);
    }
    function chooseSide(cv, x, y, w) {
        ['left','right'].forEach((who,i) => {
            key(cv,who,x+i*w/2,y,w/2,66,i?'Right rear':'Left rear',() => {
                if (side === who) return;
                const view = seatView;
                navigate(page);
                seatView = view;
                side = who;
            },side === who);
        });
    }
    function climate(cv,s) {
        const c = s.climate;
        cabin(cv);
        [['On',c.on,()=>rear.climatePower(true)],['Off',c.on===false,()=>rear.climatePower(false)],
            ['Auto',c.auto,()=>rear.setClimateMode(true)],['Sync',c.sync,()=>rear.setClimateSync(!c.sync)]]
            .forEach(([label,on,fn],i) =>
                segment(cv,'mode'+i,30+190*i,85,190,65,label,()=>run('Rear climate: '+label,fn),on));
        ['left','right'].forEach((who,i) => {
            const x = 30 + 390*i, value = c[who];
            const valid = Number.isFinite(value) && value>=16 && value<=32;
            cv.text(i?'Right rear':'Left rear',x+185,196,30,T.dim,MID);
            UI.fit(cv,valid && c.on!==false ? value+'°C':'--',x+185,266,52,189,T.text,MID);
            const set = n => run('Rear temperature', () => rear.setClimateTemperature(who, n));
            const step = delta => valid ? set(value+delta) : report('Waiting for the rear temperature. Select 22°C to set it directly.');
            key(cv,who+'-',x,213,83,70,'-',() => step(-1));
            key(cv,who+'+',x+287,213,83,70,'+',() => step(1));
            key(cv,who+'22',x,293,370,60,'Set 22°C',() => set(22),value===22 && c.on!==false);
        });
        fan(cv,62,414,T.dim);
        for (let n=1;n<=9;n++) {
            const x=106+(n-1)*76, h=2+1.6*n;
            const on = c.on!==false && !c.auto && c.blower===n;
            segment(cv,'blower'+n,x,376,76,80,String(n),()=>run('Blower '+n,()=>rear.setBlower(n)),on);
            cv.fillRect(x+24,448-h,28,h,on?T.orange:'#bfc4cd87');
        }
        if (c.sync) hint='Following front climate settings.';
    }

    function massage(cv,s) {
        const st = s[side];
        split(cv,930);
        chooseSide(cv,0,77,928);
        programmes.forEach((name,i) => {
            const x=28+i%2*440,y=174+Math.floor(i/2)*87;
            key(cv,'program'+i,x,y,432,80,name,()=>run(name,()=>rear.setMassage(side,st.massage || 1,i+1)),
                st.program===i+1 && !!st.massage);
        });
        cv.text('Intensity',42,418,34,T.text);
        [0,1,2,3].forEach(i => segment(cv,'intensity'+i,294+150*i,361,150,90,i?String(i):'Off',
            ()=>run('Massage',()=>rear.setMassage(side,i,st.program || 1)),st.massage===i));
        if (seatArt(cv) && st.massage) {
            const x=side==='right'?1316:1216;
            const y=[0,318,300,253,375][st.program];
            if (y) for(let i=0;i<st.massage;i++) {
                const r=24+i*15;
                cv.arc(x,y,r-3,r,0,360,withAlpha(T.orange,.9-.19*i));
            }
        }
    }

    function seatArt(cv) {
        if (g12(cv,side==='left'?'tempLeft':'tempRight',934,77)) return true;
        studioArt(cv,side==='left'?2:1,934,77,666,442);
        return false;
    }

    function seatClimate(cv,s) {
        const st = s[side];
        split(cv,930);
        chooseSide(cv,0,77,928);
        ['heat','vent'].forEach((kind,row)=>{
            const y = 181 + row*156, name = row?'Ventilation':'Heating';
            if (row) fan(cv,62,y+45,st.vent?'#83deef':T.dim);
            else heat(cv,62,y+45,st.heat?'#ff9b73':T.dim);
            cv.text(name,107,y+57,34,T.text);
            [0,1,2,3].forEach(n => segment(cv,kind+n,294+150*n,y+1,150,90,n?String(n):'Off',
                ()=>run(name,()=>rear.setSeatClimate(side,kind,n)),st[kind]===n));
        });
        if (seatArt(cv) && (st.heat || st.vent)) {
            const x=side==='right'?1316:1216;
            for(let i=0;i<10;i++) {
                cv.roundRect(x-91+4*i,210+6*i,182-8*i,220-12*i,43,
                    withAlpha(st.heat?'#ff6327':'#4ccfff',.024*(st.heat || st.vent)));
            }
        }
    }

    function cabin(cv) {
        split(cv,820);
        if (!g12(cv,'cabin',824,77)) studioArt(cv,5,824,77,776,442);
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
        const online = s.lighting.flexLight === 'Online';
        const sides = ['left', 'right'];
        const available = side => online && typeof s.lights[side] === 'boolean';
        const layout = sides.map(available).join(':');
        if (lightLayout !== layout) {
            if (selected>=tabs.length) selected = sides.some(available) ? tabs.length : 0;
            lightLayout = layout;
        }
        const checking = s.lighting.flexLight === 'Checking';
        sides.forEach((side,i) => {
            const y = 87 + i*192;
            const name = i ? 'Right' : 'Left';
            const label = name + ' reading light';
            cv.text(label,32,y+51,34,T.text);
            if (available(side)) {
                // The image faces backwards; vehicle right is on the left.
                if (s.lights[side]) {
                    const x=i?968:1456, sign=i?1:-1;
                    for(let n=0;n<10;n++) {
                        const end=x+sign*(95-5*n), half=138-10*n;
                        cv.quad([[x-12,112],[x+12,112],[end+half,470-22*n],[end-half,470-22*n]],'#ffe7a50b');
                    }
                    cv.circle(x,111,10,'#fff2c9bd');
                }
                [false,true].forEach((value,k) => key(cv,side+(value?'On':'Off'),428+k*182,y,178,78,
                    value?'On':'Off',()=>run(label+(value?' on':' off'),()=>rear.setLight(side,value),true),
                    s.lights[side]===value));
            } else {
                cv.text(checking?'Checking…':'Roof switch',768,y+50,30,T.dim,RIGHT);
            }
            UI.rule(cv,32,y+86,756);
            cv.text(name+' courtesy light',32,y+148,34,T.text);
            const mode = online ? s.lights[side+'Courtesy'] : null;
            cv.text(mode == null ? '—' : mode?'On':'Off',768,y+147,30,T.dim,RIGHT);
            if (!i) UI.rule(cv,0,y+182,820);
        });
        hint = checking ? 'Checking rear reading lights…' : sides.some(available)
            ? 'Use the overhead switches for the courtesy lights.'
            : 'Rear lamps unavailable in iDrive. Use the switches above the rear seats.';
    }

    function screens(cv,s) {
        split(cv,1024);
        chooseSide(cv,0,77,482);
        UI.divider(cv,484,77,394);
        const screen=s.screens[side];
        const on=/USER_ON|FULL_ON|ENTERTAINMENT|WELCOME|ICONIC|^ON$/.test(String(screen || ''));
        if (!g12.cabin || !g12.cabin(cv,'console',1028,77)) studioArt(cv,4,1028,77,572,343);
        const valid = Number.isFinite(s.screens.brightness) && s.screens.brightness>=0 && s.screens.brightness<=100;
        const b=valid?s.screens.brightness:50;
        if (!screen || valid) {
            cv.gradientRect(1028,366,572,154,[[0,'#06101a00'],[.56,'#06101add'],[1,'#06101aff']]);
            cv.text(!screen?'Status unavailable':'Brightness  '+b+'%',1314,452,31,T.text,MID);
        }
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
        const seat = side, y = 352, h = 88;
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
        if (lounge.step === 'confirm' || lounge.step === 'skip') showLounge('pick');
        else clear();
    }
    function commitLounge() {
        if (!lounge || Date.now() < lounge.readyAt || rear.busy) return;
        const {step, slot} = lounge;
        clear(); // invalidate this screen's callbacks before any asynchronous work
        if (step === 'save') return run('Save memory '+slot,()=>rear.storeSeatMemory(side,slot));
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
        const pick = step === 'pick', forget = step === 'forget', save = step === 'save', skip = step === 'skip';
        const heading = save ? 'Overwrite '+side+' rear '+preset+'?' : skip ? 'Start without saving?' :
            pick ? 'Front passenger memory' : forget ? 'Forget return to '+preset+'?' : 'Overwrite front passenger '+preset+'?';
        const detail = save ? 'This replaces the selected rear seat preset with its current position.' :
            skip ? 'Lounge off will not restore the front passenger position.' :
            pick ? 'Save the seat position before it moves forward. Lounge off will return the seat to this position.' :
            forget ? 'Lounge off will no longer restore front passenger '+preset+'. The preset stays in the car.' :
            'The current front passenger seat position will replace the existing preset in '+preset+'. This cannot be undone.';

        split(cv,1096);
        studioArt(cv,side==='left'?2:1,1100,77,500,329);
        cv.text(save?'Rear seat memory':'Executive Lounge',1350,445,32,T.text,MID);
        cv.text(heading,34,152,42,pick ? T.text : T.amber);
        UI.lines(cv,detail,35,221,31,505,T.text);
        UI.lines(cv,pick ? 'Only choose a preset your car supports.' : forget || save ? 'No seats will move.' :
            skip ? 'No passenger preset will be used.' : 'Lounge starts after the position is saved.',
            35,392,28,508,T.dim);

        // Cancel is the first rotary target. The destructive action is never
        // under a slot button, even on a renderer that immediately repaints.
        key(cv,'loungeCancel',578,371,486,74,'Cancel',clear);
        if (pick) {
            cv.text('Choose a passenger preset',578,142,30,T.dim);
            for (let i=1;i<=3;i++) segment(cv,'loungeM'+i,578+(i-1)*162,161,162,83,'M'+i,()=>showLounge('confirm',i));
            key(cv,'loungeSkip',578,286,486,74,'Start without saving',()=>showLounge('skip'));
        } else {
            if (!forget && !save) key(cv,'loungeBack',578,165,486,74,'Choose another preset',loungeBack);
            key(cv,forget?'loungeForget':'loungeConfirm',578,286,486,74,
                save ? 'Overwrite '+preset : skip ? 'Start Lounge' :
                    forget ? 'Forget return to '+preset : 'Overwrite '+preset+' and start',commitLounge,true);
        }
        if (!forget && !save) hint = 'Keep the front passenger seat, right rear seat and footrest clear.';
    }

    function selectPart(i) {
        if (part===i && seatView==='adjust') return;
        // A second tap on the part list must not start a hold underneath.
        if (seatView==='parts') ignoreSeatTapsUntil=Date.now()+DOUBLE_TAP_MS;
        changeSeatView('adjust');
        part=i;
    }

    // The tablet uses markers on the seat. A marker selects its
    // adjustment only; moving the seat still requires the separate controls.
    function seatMarkers(cv) {
        const parts = [[6,1320,170],[4,1320,237],[3,1316,303],
            [7,1312,368],[5,1190,435],[0,1302,434]];
        for(const [index,rightX,y] of parts) {
            const x=side==='right'?rightX:2532-rightX;
            const chosen=part===index || (index===0 && part===1) || (index===5 && part===2);
            if (!cv.own && !chosen) continue;
            const z=chosen?10:7;
            cv.roundRect(x-z-2,y-z-2,2*z+4,2*z+4,3,'#06101aca');
            cv.roundRect(x-z,y-z,2*z,2*z,2,T.orange);
            cv.fillRect(x-z+3,y-z+3,2*z-6,2*z-6,chosen?T.text:'#12628d');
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

    function changeSeatView(view) {
        if (!usable() || page!==2) return;
        if (hold || rear.state.seatMotion.active) rear.stopSeatMovement().catch(report);
        clear();
        seatView = view;
    }
    function memory(cv) {
        ['Recall','Save'].forEach((name,i)=>{
            const y=231+76*i;
            cv.text(name,40,y+46,32,T.text);
            for (let n=1;n<=3;n++) segment(cv,name+n,232+(n-1)*222,y,222,70,'M'+n,
                () => i ? showLounge('save',n) : run('Recall memory '+n,()=>rear.recallSeatMemory(side,n)));
        });
        key(cv,'visibility',32,389,426,68,'Visibility',()=>run('Visibility',()=>rear.visibilityMode()));
        key(cv,'reset',466,389,430,68,'Reset both',()=>run('Reset',()=>rear.resetRearSeats()));
    }
    function executive(cv,s) {
        if (side!=='right') {
            cv.text('Executive Lounge uses the right rear seat.',464,298,34,T.text,MID);
            key(cv,'chooseRight',135,349,660,79,'Select right rear',()=>{
                navigate(2);
                side='right';
                seatView='lounge';
            });
            return;
        }
        const slot=s.loungeSlot;
        const caption=slot ? 'Passenger position saved in M'+slot : 'Choose whether to save the passenger seat position.';
        UI.fit(cv,caption,464,298,34,856,T.text,MID);
        key(cv,'lounge0',32,349,426,79,slot?'Forget return...':'Lounge on',
            ()=>showLounge(slot?'forget':'pick',slot));
        key(cv,'lounge1',466,349,430,79,slot?'Lounge off (M'+slot+')':'Lounge off',
            ()=>run('Lounge off',()=>rear.loungeMode(false),true));
        hint = slot ? 'Lounge off restores front passenger M'+slot+'. Keep seats and footrest clear.' :
            'Lounge off retracts the footrest and resets the right rear seat.';
    }
    function adjustment(cv) {
        const all = PARTS.slice(0,side==='right'?10:8);
        if (seatView==='parts') {
            all.forEach((v,i)=>{
                const x=18+i%2*448, y=227+57*Math.floor(i/2);
                segment(cv,'part'+i,x,y,446,57,v[1],()=>selectPart(i),part===i);
            });
            return;
        }
        const row = all[part];
        key(cv,'prev',32,240,136,82,'',()=>selectPart((part+all.length-1)%all.length),false,T.text,'left');
        key(cv,'parts',172,240,584,82,row[1],()=>changeSeatView('parts'),false,T.orange,'down');
        key(cv,'next',760,240,136,82,'',()=>selectPart((part+1)%all.length),false,T.text,'right');
        if (row[0]==='lumbar') {
            ['Up','Down','Firmer','Softer'].forEach((label,i)=>movement(cv,'move'+i,label,
                'LUMBAR_'+['UP','DOWN','INFLATE','DEFLATE'][i],undefined,32+i*217,213));
        } else {
            for(let i=0;i<2;i++) movement(cv,'move'+i,row[2+i],row[4+i],
                row[0]==='front'?'FRONT_RIGHT':undefined,32+i*434,430);
        }
        hint=cv.own?'Select a point on the seat, then hold a direction to adjust it.':
            'Select an adjustment, then choose a direction to move the seat.';
    }
    function seats(cv,s) {
        if (lounge) return loungeOptions(cv);
        split(cv,930);
        chooseSide(cv,0,77,928);
        ['adjust','memory','lounge'].forEach((view,i)=>{
            const on=seatView===view || view==='adjust' && seatView==='parts';
            segment(cv,view,i*309,151,309,62,['Adjust','Memory','Lounge'][i],()=>changeSeatView(view),on);
        });
        const art=seatArt(cv);
        key(cv,'stop',1368,90,214,69,'Stop adjustment',stop,s.seatMotion.active,T.red);
        if (seatView==='memory') memory(cv);
        else if (seatView==='lounge') executive(cv,s);
        else {
            adjustment(cv);
            if (art) seatMarkers(cv);
        }
        const motion=s.seatMotion;
        if (motion.active) hint=motion.label + (motion.step && motion.label!=='Manual adjustment' ? ': '+motion.step : '');
    }

    function render(cv) {
        actions = [];
        holds = [];
        hint = '';
        const captured=actions;
        // The native fallback has no touch targets. Let it step through
        // the seven tabs with the same Next/Previous/Select controls.
        const pick=i=>{ if (usable() && actions===captured) navigate(tabPages[i]); };
        UI.header(cv,'Rear cabin',tabs,tabPages.indexOf(page),pick,()=>{
            if (usable() && actions===captured) native('back');
        },'REAR');
        if (!cv.own && !lounge) tabs.forEach((_,i)=>{
            if (selected===i) cv.strokeRoundRect(257+i*192,1,190,68,2,3,T.text);
            actions.push(()=>{
                pick(i);
                selected=tabs.length; // the first control on the chosen tab
            });
        });
        [null,climate,seats,massage,seatClimate,shades,screens,lighting][page](cv,rear.state);
        const text = (page===2 && rear.state.seatMotion.active) ? hint : message || hint;
        if (text) {
            const narrow = page===2 && seatView==='parts' && !lounge;
            const x=narrow?934:0;
            cv.gradientRect(x,470,1600-x,50,[[0,'#101722'],[1,T.bg]]);
            UI.rule(cv,x+14,470,1572-x);
            UI.fit(cv,text,x+30,503,25,1540-x,lounge || (message && error) ? T.amber : T.dim);
        }
    }

    function native(action) {
        if (!usable()) return;
        if (action === 'back') {
            if (lounge) return loungeBack();
            if (page===2 && seatView!=='adjust') return changeSeatView('adjust');
            return home();
        }
        if (action === 'stop' && page===2) return lounge ? clear() : stop();
        if (!actions.length) return;
        if (action === 'change') return actions[selected] && actions[selected]();
        if (action === 'prev' || action === 'next') {
            selected=(selected+(action==='prev'?-1:1)+actions.length)%actions.length;
            redraw();
        }
    }
    return {render, native, onTouch, setActive, reset, open, section:()=>page};
}

module.exports={createRearPage};
