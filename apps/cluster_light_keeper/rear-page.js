'use strict';

const path = require('path');
const {setImage} = require('./kit/record');
const {RearControl} = require('./rear-control');
const UI = require('./interface');
const {T, MID, RIGHT} = UI;
const background = require('./kit/canvas').rgba(T.bg);
const DOUBLE_TAP_MS = 500;
const pages = ['Rear control', 'Climate', 'Seats', 'Massage', 'Seat climate', 'Shades', 'Screens'];
const names = [null,'tc-seat-right','tc-seat-left','tc-massage','tc-rse','tc-shades','tc-climate-left','tc-climate-right'];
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
const images = {};
let pack;

// Inflate only the illustrations used by the current view. An absent picture
// must not block opening or leaving a page, or operating its controls.
function picture(cv, index, x, y, w, h) {
    if (!(index in images)) {
        images[index] = null;
        try {
            if (!pack) pack = require('./kit/pack').open(path.join(__dirname, 'rear-art'));
            const im = pack.json(names[index] + '.json');
            const data = Buffer.from(im.rgba, 'base64');
            if (data.length === im.w * im.h * 4) {
                const id = 0x4354000 + index;
                // The kit's PNG fallback draws opaque pixels. Composite against
                // the same background here for both renderers, once per image.
                for (let n=0; n<data.length; n+=4) {
                    const alpha=data[n+3];
                    if (alpha===255) continue;
                    for (let j=0; j<3; j++) {
                        data[n+j] = Math.round((data[n+j]*alpha + background[j]*(255-alpha))/255);
                    }
                    data[n+3]=255;
                }
                setImage(id, im.w, im.h, data);
                images[index] = {id, w: im.w, h: im.h};
            }
        } catch (_) {}
    }
    const a = images[index];
    if (!a) return;
    const k = Math.min(w / a.w, h / a.h);
    cv.image(a.id, x+(w-a.w*k)/2, y+(h-a.h*k)/2, a.w*k, a.h*k);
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
    function key(cv, id, x, y, w, h, label, fn, on, ink) {
        if (on) UI.highlight(cv,x,y,w,h);
        else cv.gradientRect(x,y,w,h,[[0,'#2a2e34'],[1,'#191c21']]);
        const size = Math.min(29, Math.floor(29*(w-14)/cv.textWidth(label,29)));
        cv.text(label,x+w/2,y+h/2+size*0.34,size,ink || T.text,MID);
        target(cv,id,x,y,w,h,fn);
    }
    function chooseSide(cv, x, y, w) {
        ['left','right'].forEach((who,i) => {
            key(cv,who,x+i*(w+8)/2,y,(w-8)/2,62,i?'Right rear':'Left rear',() => {
                if (side === who) return;
                navigate(page);
                side = who;
            },side === who);
        });
    }
    function overview(cv) {
        for (let i=1;i<pages.length;i++) {
            const y = 20 + (i-1)*80;
            if (i > 1) cv.fillRect(400,y,470,1,T.line);
            cv.text(i===6?'Rear screens':pages[i],411,y+52,35,T.text);
            cv.polyline([[835,y+30],[845,y+40],[835,y+50]],3,T.dim);
            target(cv,'page'+i,382,y,500,80,() => navigate(i));
        }
        ['left','right'].forEach((who,i)=>{
            const x=902+330*i;
            picture(cv,i?1:2,x,24,330,331);
            cv.text(i?'Right rear':'Left rear',x+165,411,32,T.text,MID);
            cv.rampRect(x+48,434,234,2,0,['#f44e1900',T.orange,'#f44e1900']);
            target(cv,'seat-'+who,x,26,330,427,()=>{ side=who; navigate(2); });
        });
    }

    function climate(cv, s) {
        const c = s.climate;
        ['left','right'].forEach((who,i) => {
            const x = 30 + 404*i, value = c[who];
            const valid = Number.isFinite(value) && value>=16 && value<=32;
            picture(cv,6+i,x+128,144,124,165);
            cv.text(i?'Right rear':'Left rear',x+190,127,29,T.text,MID);
            const temp = valid ? value + '°C' : '--';
            cv.text(temp,x+190,332,49,'#67dcee',MID);
            const set = n => run('Rear temperature', () => rear.setClimateTemperature(who, n));
            const step = delta => valid ? set(value+delta) : report('Waiting for the rear temperature. Select 22°C to set it directly.');
            key(cv,who+'-',x,365,110,76,'-',() => step(-1));
            key(cv,who+'22',x+118,365,144,76,'22°C',() => set(22),value===22);
            key(cv,who+'+',x+270,365,110,76,'+',() => step(1));
        });
        cv.fillRect(840,102,1,351,T.line);
        const modes=[
            ['On',c.on,()=>rear.climatePower(true)],['Off',c.on===false,()=>rear.climatePower(false)],
            ['Auto',c.auto,()=>rear.setClimateMode(true)],['Sync',c.sync,()=>rear.setClimateSync(!c.sync)]
        ];
        modes.forEach(([label,on,fn],i) =>
            key(cv,'mode'+i,886+172*i,117,163,75,label,()=>run('Rear climate: '+label,fn),on));
        cv.text('Rear blower',886,263,31,T.text);
        cv.text(c.auto?'Auto':String(c.blower || '--'),1560,263,32,T.orange,RIGHT);
        for (let n=1;n<=9;n++) {
            key(cv,'blower'+n,886+(n-1)*76,286,69,69,String(n),
                () => run('Blower '+n, () => rear.setBlower(n)), !c.auto && c.blower===n);
        }
        cv.text('Sync follows the front climate settings.',886,426,27,T.dim);
        hint = 'Select a blower level for manual mode.';
    }

    function massage(cv, s) {
        const st = s[side];
        chooseSide(cv,50,106,586);
        picture(cv,3,44,199,604,230);
        cv.text('Programme',710,145,30,T.dim);
        cv.text('Intensity',1220,145,30,T.dim);
        ['Whole body','Back','Shoulders','Lumbar'].forEach((name,i) => {
            key(cv,'program'+i,710,172+73*i,475,63,name,
                () => run(name,()=>rear.setMassage(side,st.massage || 1,i+1)),st.program===i+1 && !!st.massage);
            key(cv,'intensity'+i,1220,172+73*i,331,63,i?'Level '+i:'Off',
                () => run('Massage',()=>rear.setMassage(side,i,st.program || 1)),st.massage===i);
        });
    }

    function seatClimate(cv,s) {
        const st = s[side];
        picture(cv,side==='left'?2:1,46,99,482,359);
        chooseSide(cv,600,108,590);
        ['heat','vent'].forEach((kind,row)=>{
            const y = 223 + row*118, name = row?'Ventilation':'Heating';
            cv.text(name,600,y+47,32,T.text);
            [0,1,2,3].forEach(n => key(cv,kind+n,858+174*n,y,164,76,n?String(n):'Off',
                () => run(name,()=>rear.setSeatClimate(side,kind,n)),st[kind]===n));
        });
    }

    function shades(cv) {
        picture(cv,5,21,106,632,360);
        cv.text('Individual shades',690,159,31,T.dim);
        ['Left door','Rear blind','Right door'].forEach((name,i) => {
            const which = ['left','rear','right'][i];
            key(cv,which,690+i*295,186,282,76,name,()=>run(name,()=>rear.shade(which,'toggle')));
        });
        cv.text('All shades',690,337,31,T.dim);
        ['Open all','Close all'].forEach((name,i) => key(cv,'all'+i,690+i*443,360,429,76,name,
            ()=>run(name,()=>rear.shade('all',i?'close':'open'))));
    }

    function screens(cv,s) {
        chooseSide(cv,32,104,436);
        picture(cv,4,50,179,400,225);
        const screen=s.screens[side];
        const on=/USER_ON|FULL_ON|ENTERTAINMENT|WELCOME|ICONIC|^ON$/.test(String(screen || ''));
        cv.text(!screen?'Status unavailable':on?'Display on':'Display off',250,450,28,T.dim,MID);
        const b=Number.isFinite(s.screens.brightness)?s.screens.brightness:50;
        [true,false].forEach((v,i) => {
            const x=506+i*210;
            key(cv,'screen'+i,x,135,202,72,v?'Power on':'Power off',()=>run('Screen power',
                ()=>rear.screenPower(side,v)),!!screen && on===v);
            key(cv,'brightness'+i,x,335,202,72,i?'Brighter':'Dimmer',()=>run('Brightness',
                ()=>rear.screenBrightness(b+(i?10:-10))));
        });
        key(cv,'focus',506,235,412,72,'Select '+side+' display',()=>run('Screen selection',
            ()=>rear.screenFocus(side)),String(s.screens.focus).toLowerCase().includes(side));
        cv.fillRect(968,100,1,344,T.line);
        const btn = (label,col,row,command) => key(cv,'remote'+label,1011+col*188,111+row*83,178,72,label,
            ()=>run(label,()=>rear.remote(row===3?'command':'direction',command || label.toUpperCase(),side)));
        btn('Up',1,0);
        btn('Left',0,1); btn('OK',1,1,'CENTER'); btn('Right',2,1);
        btn('Down',1,2);
        btn('Home',0,3); btn('Back',1,3); btn('Play',2,3);
    }

    function movement(cv, id, label, action, position, x, width) {
        const seat = side, y = 392, h = 70;
        const move = duration => run(label,()=>rear.moveSeat(seat,action,duration,position));
        key(cv, id, x, y, width, h, label, ()=>move(850),hold && hold.id===id);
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

        picture(cv,1,24,106,321,288);
        cv.text('Executive Lounge',184,431,31,T.text,MID);
        cv.fillRect(363,109,1,336,T.line);
        cv.text(heading,409,166,40,pick ? T.text : T.amber);
        UI.lines(cv,detail,410,228,30,553,T.text);
        UI.lines(cv,pick ? 'Only choose a preset your car supports.' : forget ? 'No seats will move.' : 'Lounge starts after the position is saved.',
            410,394,28,551,T.dim);

        // Cancel is the first rotary target. The destructive action is never
        // under a slot button, even on a renderer that immediately repaints.
        key(cv,'loungeCancel',1014,374,552,74,'Cancel',clear);
        if (pick) {
            cv.text('Choose a passenger preset',1014,142,30,T.dim);
            for (let i=1;i<=3;i++) key(cv,'loungeM'+i,1014+(i-1)*188,161,176,83,'M'+i,()=>showLounge('confirm',i));
            key(cv,'loungeSkip',1014,286,552,74,'Start without saving',commitLounge);
        } else {
            if (!forget) key(cv,'loungeBack',1014,165,552,74,'Choose another preset',loungeBack);
            key(cv,forget?'loungeForget':'loungeConfirm',1014,286,552,74,
                forget ? 'Forget return to '+preset : 'Overwrite '+preset+' and start',commitLounge,true);
        }
        if (!forget) hint = 'Keep the front passenger seat, right rear seat and footrest clear.';
    }

    function seats(cv,s) {
        if (lounge) return loungeOptions(cv);
        const all = PARTS.slice(0,side==='right'?10:8);
        const row = all[part];
        chooseSide(cv,28,95,478);
        key(cv,'visibility',28,166,235,58,'Visibility',()=>run('Visibility',()=>rear.visibilityMode()));
        key(cv,'reset',271,166,235,58,'Reset both',()=>run('Reset',()=>rear.resetRearSeats()));
        if (side==='right') {
            const slot = s.loungeSlot;
            key(cv,'lounge0',28,233,235,58,slot?'Forget return...':'Lounge on',
                ()=>showLounge(slot?'forget':'pick',slot));
            key(cv,'lounge1',271,233,235,58,slot?'Lounge off (M'+slot+')':'Lounge off',
                ()=>run('Lounge off',()=>rear.loungeMode(false),true));
        }
        if (side==='left') cv.text('Lounge is on the right rear seat.',30,273,27,T.dim);
        ['Recall','Save'].forEach((name,i)=>{
            const y=315+78*i;
            cv.text(name,30,y+44,28,T.dim);
            for (let n=1;n<=3;n++) key(cv,name+n,147+(n-1)*122,y,114,65,String(n),
                ()=>run(name+' memory '+n,()=>i?rear.storeSeatMemory(side,n):rear.recallSeatMemory(side,n)));
        });

        picture(cv,side==='left'?2:1,535,92,415,278);
        key(cv,'stop',554,393,376,68,'Stop adjustment',stop,false,T.red);
        all.forEach((v,i)=>{
            key(cv,'part'+i,984+i%2*297,95+56*Math.floor(i/2),286,50,v[1],()=>{
                if (part===i) return;
                navigate(2);
                part=i;
            },part===i);
        });
        if (row[0]==='lumbar') {
            ['Up','Down','Firmer','Softer'].forEach((label,i)=>movement(cv,'move'+i,label,
                'LUMBAR_'+['UP','DOWN','INFLATE','DEFLATE'][i],undefined,984+i*148,139));
        } else {
            for (let i=0;i<2;i++) movement(cv,'move'+i,row[2+i],row[4+i],
                row[0]==='front'?'FRONT_RIGHT':undefined,984+i*297,286);
        }
        const motion=s.seatMotion;
        hint = motion.active ? motion.label + (motion.step && motion.label!=='Manual adjustment' ? ': '+motion.step : '') :
            s.loungeSlot ? 'Lounge off restores front passenger M'+s.loungeSlot+'. Keep seats and footrest clear.' :
            'Lounge off retracts the footrest and resets the right rear seat. No front passenger position saved.';
    }

    function render(cv) {
        actions = [];
        holds = [];
        hint = '';
        if (page === 0) return overview(cv);
        pages.forEach((name,i) => {
            const x = i===0 ? 0 : 278+(i-1)*220, width = i===0 ? 276 : 218;
            if (page===i) UI.highlight(cv,x,0,width,74);
            if (i===0) cv.polyline([[39,24],[26,37],[39,50]],4,T.orange);
            cv.text(name,x+width/2+(i?0:12),48,30,i?T.text:T.orange,MID);
            if (cv.own) target(cv,'page'+i,x,0,width,74,()=>navigate(i));
        });
        cv.fillRect(0,75,1600,1,T.line);
        [overview,climate,seats,massage,seatClimate,shades,screens][page](cv,rear.state);
        let text = (page===2 && rear.state.seatMotion.active) ? hint : message || hint;
        if (text) cv.text(text,30,503,24,lounge || (message && error)?T.amber:T.dim);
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
