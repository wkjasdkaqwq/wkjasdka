const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const home = fs.readFileSync(path.join(root, 'community.html'), 'utf8');
const feedScript = fs.readFileSync(path.join(root, 'script/community-home-feed-footer.js'), 'utf8');
const languageCss = fs.readFileSync(path.join(root, 'script/language-picker.css'), 'utf8');
const markerStyle = home.match(/\.community-time-period\s*\{[^}]+\}/)?.[0] || '';
const postModalStyle = home.match(/\.community-home-post-modal\s*\{[^}]+\}/)?.[0] || '';
const browser = process.env.CHROMIUM_PATH || spawnSync('which', ['chromium'], { encoding: 'utf8' }).stdout?.trim() || '';

test('live snapshots and display formats update the actual DOM without losing SPA state', { skip: !browser && 'Chromium is not installed', timeout: 30000 }, async () => {
    const main = home.match(/<main id="mainContent"[\s\S]*?<\/main>/)?.[0]?.replace(' inert', '');
    assert.ok(main, 'actual Community main markup is required');
    assert.ok(markerStyle, 'Chinese time-marker CSS is required');
    assert.ok(postModalStyle, 'actual Community post modal CSS is required');
    assert.match(feedScript, /function mountCommunityDialogs\(\) \{[\s\S]*?document\.body\.append\(element\)/,
        'actual Community dialogs must be portaled to the document root');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-snapshot-browser-'));
    const markup = `<!doctype html><html lang="en"><head><style>${languageCss}${postModalStyle}#mainContent{height:300px;overflow:auto}${markerStyle}#communityHideConfirmDialog,#communityDeleteConfirmDialog{transition:none!important}</style></head><body>${main}
    <pre id="result"></pre>
    <script>
      const own = {id:'11111111-1111-4111-8111-111111111111',username:'viewer',handle:'viewer',author:'Old Name',avatarUrl:'/old.svg',content:'Own post',createdAt:'2026-12-01T12:00:00Z'};
      const other = {...own,id:'22222222-2222-4222-8222-222222222222',username:'other',handle:'other',author:'Other Name',avatarUrl:'/other.svg'};
      const snap = (overrides={}) => ({success:true,isOwnProfile:true,username:'viewer',handle:'viewer',nickname:'New Name',avatarUrl:'/new.svg',description:'New bio',gender:'female',birthDate:'1995-06-17',...overrides});
      const dispatch = data => window.dispatchEvent(new CustomEvent('community:profile-snapshot-change',{detail:data}));
      window.SiteI18n = {locale:'en'};
      window.fetch = async function(input, options={}) {
        const url = new URL(input, location.origin);
        let data;
        if (url.pathname.includes('/posts/profile/')) {
          data = await new Promise(resolve => window.releaseProfile = resolve);
        } else if (url.pathname.endsWith('/comments')) {
          data = await new Promise(resolve => window.releaseComments = resolve);
        } else if (url.pathname === '/community-api/posts') {
          data = {success:true,viewer:{username:'viewer',handle:'viewer',avatarUrl:'/old.svg'},posts:url.searchParams.has('author')?[{...own}]:[{...own},{...other}],nextCursor:null};
        } else throw Error('Unexpected request: '+url.pathname);
        return {ok:true,status:200,json:async()=>data};
      };
    </script><script>${feedScript}</script>
    <script>
      (async function(){
        const check=(v,m)=>{if(!v)throw Error(m)};
        const wait=async(fn,m)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10))}throw Error(m)};
        const q=s=>document.querySelector(s);
        await wait(()=>document.querySelectorAll('#communityPosts .community-home-post').length===2,'feed did not load');
        const composerDialog=q('#communityPostDialog');
        check(composerDialog.parentElement===document.body,'composer dialog was not mounted in the document body');
        const composerRect=composerDialog.getBoundingClientRect();
        check(Math.abs(composerRect.top)<1 && Math.abs(composerRect.left)<1
          && Math.abs(composerRect.width-innerWidth)<1 && Math.abs(composerRect.height-innerHeight)<1,
          'composer backdrop does not cover the full viewport');
        await wait(()=>q('#communityPosts .community-home-post .community-home-avatar img'),'feed image did not load');
        const cards=[...document.querySelectorAll('#communityPosts .community-home-post')];
        const menu=cards[0].querySelector('.community-home-post-menu-toggle');
        menu.click();
        const menuFocus=document.activeElement;
        const initialUrl=location.href;
        dispatch(snap());
        await wait(()=>cards[0].querySelector('.community-home-avatar img')?.src.endsWith('/new.svg'),'new avatar did not load');
        check(q('#communityPosts .community-home-post')===cards[0],'feed card replaced');
        check(cards[0].querySelector('.community-home-post-author').textContent==='New Name','own feed name');
        check(cards[1].querySelector('.community-home-post-author').textContent==='Other Name','other feed name changed');
        check(menu.getAttribute('aria-expanded')==='true' && document.activeElement===menuFocus,'post menu/focus lost');
        check(location.href===initialUrl,'snapshot changed route');
        cards[0].querySelector('.community-home-post-open').click();
        await wait(()=>window.releaseComments && q('#communityPostDetailContent .community-home-post'),'detail/comments request did not start');
        await new Promise(resolve => setTimeout(resolve, 50));
        const input=q('.community-home-comment-input');input.value='unsent draft';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(2,6);
        dispatch(snap({nickname:'Latest',avatarUrl:null}));
        releaseComments({success:true,commentCount:2,comments:[
          {id:'c1',username:'viewer',handle:'viewer',author:'Old Name',avatarUrl:'/old.svg',content:'Mine',createdAt:own.createdAt},
          {id:'c2',username:'other',handle:'other',author:'Other Name',avatarUrl:'/other.svg',content:'Theirs',createdAt:own.createdAt}
        ]});
        await wait(()=>document.querySelectorAll('.community-home-comment').length===2,'comments not loaded');
        const comments=[...document.querySelectorAll('.community-home-comment')];
        check(comments[0].querySelector('.community-home-comment-author').textContent==='Latest','stale comment won');
        check(comments[1].querySelector('.community-home-comment-author').textContent==='Other Name','other comment changed');
        check(q('.community-home-comment-input')===input,'loading comments replaced input');
        check(document.activeElement===input,'loading comments defocused input: '+document.activeElement?.outerHTML);
        check(input.selectionStart===2 && input.selectionEnd===6,'loading comments lost selection');
        const card=q('#communityPostDetailContent .community-home-post');
        const detailUrl=location.href;
        window.communityDisplayFormatSnapshot={tag:'changed'};
        window.CommunityDisplayFormat={formatDateTime:(date,locale,s)=>s.tag+':'+date.toISOString(),formatDate:()=> 'changed birthday'};
        window.dispatchEvent(new Event('community:display-format-change'));
        dispatch(snap({nickname:'Final',avatarUrl:null}));
        window.dispatchEvent(new Event('site:languagechange'));
        const times=[...document.querySelectorAll('#communityPostDetailContent time, #communityCommentsPanel time')].filter(t=>t.dateTime);
        check(times.length>=3 && times.every(t=>t.textContent.startsWith('changed:')),'date display format not updated');
        check(q('#communityPostDetailContent .community-home-post')===card,'detail card replaced');
        check(q('.community-home-comment-input')===input && input.value==='unsent draft','input replaced or cleared');
        check(document.activeElement===input && input.selectionStart===2 && input.selectionEnd===6,'input focus/selection lost');
        check(location.href===detailUrl,'detail route changed');
        check(comments[0].querySelector('.community-home-comment-author').textContent==='Final','comment name did not update');
        check(!comments[0].querySelector('.community-home-comment-avatar img'),'comment avatar not cleared');
        window.SiteI18n.locale='zh-CN';
        window.communityDisplayFormatSnapshot={tag:'zh'};
        window.CommunityDisplayFormat={formatDateTime:()=> '2026.12.20 下午1:05',formatDate:()=> 'changed birthday'};
        window.dispatchEvent(new Event('community:display-format-change'));
        const marker=q('#communityPostDetailContent .community-home-post time .community-time-period');
        const parentTime=marker?.parentElement;
        check(marker?.textContent==='下午','Chinese period marker was not wrapped separately');
        const markerSize=parseFloat(getComputedStyle(marker).fontSize);
        const timeSize=parseFloat(getComputedStyle(parentTime).fontSize);
        check(Math.abs(markerSize-timeSize*0.7)<0.01,'Chinese period marker is not 70% of the time font size');
        card.querySelector('.community-home-post-avatar-link').click();
        await wait(()=>window.releaseProfile && q('.community-profile-layout') && q('.community-profile-posts .community-home-post'),'profile did not load');
        const layout=q('.community-profile-layout');
        const profileCard=q('.community-profile-posts .community-home-post');
        dispatch(snap({nickname:'Profile Final',avatarUrl:null,gender:'female',birthDate:'1995-06-17'}));
        releaseProfile({success:true,isOwnProfile:true,username:'viewer',handle:'viewer',nickname:'Stale',avatarUrl:'/old.svg',gender:'male',birthDate:'2000-01-01'});
        await new Promise(r=>setTimeout(r,30));
        check(q('.community-profile-layout')===layout && q('.community-profile-posts .community-home-post')===profileCard,'profile DOM replaced');
        check(q('.community-profile-name').textContent==='Profile Final','old profile response won');
        check(q('[data-profile-info="gender"]').textContent==='Female','profile gender not updated');
        check(q('[data-profile-info="birthDate"]').dataset.profileValue==='1995-06-17','profile birthday not updated');
        check(!q('.community-profile-avatar img') && !profileCard.querySelector('.community-home-avatar img'),'stale profile image returned');
        const profileMenuToggle=profileCard.querySelector('.community-home-post-menu-toggle');
        const profileMenu=profileCard.querySelector('.community-home-post-menu');
        profileMenuToggle.click();
        await wait(()=>profileMenuToggle.getAttribute('aria-expanded')==='true' && !profileMenu.hidden,'profile post menu did not open');
        profileCard.querySelector('.community-home-post-visibility-toggle').click();
        const hideDialog=q('#communityHideConfirmDialog');
        await wait(()=>hideDialog.classList.contains('open'),'profile hide choice did not open its dialog');
        check(getComputedStyle(hideDialog).visibility==='visible','profile hide dialog visibility is '+getComputedStyle(hideDialog).visibility);
        check(hideDialog.isConnected && hideDialog.parentElement===document.body,'profile confirmation dialog was not mounted in the document body');
        const hideRect=hideDialog.getBoundingClientRect();
        check(Number(getComputedStyle(hideDialog).opacity)>0 && Math.abs(hideRect.top)<1 && Math.abs(hideRect.left)<1
          && Math.abs(hideRect.width-innerWidth)<1 && Math.abs(hideRect.height-innerHeight)<1,
          'profile confirmation backdrop does not cover the full viewport');
        q('#communityHideConfirmCancel').click();
        check(!hideDialog.classList.contains('open'),'profile confirmation dialog did not close');
        dispatch(snap({nickname:'',avatarUrl:null,gender:null,birthDate:null}));
        check(q('.community-profile-name').textContent==='viewer','cleared nickname did not fall back');
        check(q('[data-profile-info="gender"]').textContent==='Not provided' && q('[data-profile-info="birthDate"]').textContent==='Not provided','personal fields did not clear');
        q('#result').textContent='PASS';
      })().catch(error=>document.getElementById('result').textContent='FAIL '+error.stack);
    </script></body></html>`;
    const server = http.createServer((req, res) => {
        if (req.url.endsWith('.svg')) {
            res.writeHead(200, { 'content-type': 'image/svg+xml' });
            return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(markup);
    });
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}/community?tab=feed`;
        const result = await new Promise((resolve, reject) => {
            const child = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
                '--disable-background-networking', '--virtual-time-budget=7000', `--user-data-dir=${path.join(temp, 'browser')}`, '--dump-dom', url]);
            let stdout = '', stderr = '';
            child.stdout.on('data', chunk => { stdout += chunk; });
            child.stderr.on('data', chunk => { stderr += chunk; });
            child.on('error', reject);
            child.on('close', code => resolve({ code, stdout, stderr }));
        });
        assert.equal(result.code, 0, result.stderr);
        const match = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/);
        assert.ok(match, 'Chromium did not return results');
        assert.equal(match[1], 'PASS', match[1]);
    } finally {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(temp, { recursive: true, force: true });
    }
});
