(() => {
    const main = document.getElementById('mainContent');
    const pageTrack = document.querySelector('.community-page-scrollbar');
    if (!main || !pageTrack) return;

    const desktopPointer = window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)');
    const pageScroller = () => {
        const overflowY = getComputedStyle(main).overflowY;
        return /^(auto|scroll|overlay)$/.test(overflowY) && main.scrollHeight > main.clientHeight + 1
            ? main : document.scrollingElement;
    };

    function createScrollbar(track, getScroller, isAvailable) {
        const thumb = track.querySelector('.community-scrollbar-thumb');
        if (!thumb) return () => {};
        let drag = null;
        const metrics = () => {
            const scroller = getScroller();
            if (!scroller) return null;
            const viewportHeight = scroller === document.scrollingElement
                ? document.documentElement.clientHeight : scroller.clientHeight;
            return { scroller, viewportHeight, range: Math.max(0, scroller.scrollHeight - viewportHeight) };
        };
        const update = () => {
            const current = metrics();
            const trackHeight = track.clientHeight;
            const inset = parseFloat(getComputedStyle(thumb).top) || 0;
            const innerHeight = Math.max(0, trackHeight - inset * 2);
            const scrollable = desktopPointer.matches && isAvailable() && current && innerHeight > 0 && current.range > 1;
            track.classList.toggle('is-scrollable', !!scrollable);
            if (!scrollable) return;
            const thumbHeight = Math.min(innerHeight, Math.max(32, innerHeight * current.viewportHeight / current.scroller.scrollHeight));
            const progress = Math.max(0, Math.min(1, current.scroller.scrollTop / current.range));
            thumb.style.height = `${thumbHeight}px`;
            thumb.style.transform = `translateY(${(innerHeight - thumbHeight) * progress}px)`;
        };
        const move = event => {
            const current = metrics();
            if (!drag || !current) return;
            const bounds = track.getBoundingClientRect();
            const inset = (parseFloat(getComputedStyle(thumb).top) || 0) * bounds.height / track.clientHeight;
            const travel = bounds.height - inset * 2 - thumb.getBoundingClientRect().height;
            const progress = travel > 0 ? (event.clientY - bounds.top - inset - drag.offset) / travel : 0;
            current.scroller.scrollTop = Math.max(0, Math.min(1, progress)) * current.range;
            update();
        };
        track.addEventListener('pointerdown', event => {
            if (event.button !== 0 || !track.classList.contains('is-scrollable')) return;
            event.preventDefault();
            const bounds = thumb.getBoundingClientRect();
            drag = { pointerId: event.pointerId, offset: thumb.contains(event.target) ? event.clientY - bounds.top : bounds.height / 2 };
            track.classList.add('is-dragging');
            track.setPointerCapture(event.pointerId);
            move(event);
        });
        track.addEventListener('pointermove', event => {
            if (event.pointerId === drag?.pointerId) move(event);
        });
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => track.addEventListener(type, event => {
            if (event.pointerId !== drag?.pointerId) return;
            drag = null;
            track.classList.remove('is-dragging');
        }));
        track.addEventListener('wheel', event => {
            const current = metrics();
            if (!current || !track.classList.contains('is-scrollable') || event.ctrlKey) return;
            const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? current.viewportHeight : 1;
            current.scroller.scrollTop += event.deltaY * scale;
            event.preventDefault();
        }, { passive: false });
        return update;
    }

    const updatePageScrollbar = createScrollbar(
        pageTrack,
        pageScroller,
        () => !document.documentElement.classList.contains('community-interaction-locked')
    );
    let updateFrame = 0;
    const scheduleUpdate = () => {
        if (updateFrame) return;
        updateFrame = requestAnimationFrame(() => {
            updateFrame = 0;
            updatePageScrollbar();
        });
    };

    [window, main].forEach(target => target.addEventListener('scroll', scheduleUpdate, { passive: true }));
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.visualViewport?.addEventListener('resize', scheduleUpdate, { passive: true });
    if (desktopPointer.addEventListener) desktopPointer.addEventListener('change', scheduleUpdate);
    else if (desktopPointer.addListener) desktopPointer.addListener(scheduleUpdate);

    if (window.ResizeObserver) {
        const resizeObserver = new ResizeObserver(scheduleUpdate);
        resizeObserver.observe(main);
    }
    if (window.MutationObserver) {
        const mutationObserver = new MutationObserver(scheduleUpdate);
        mutationObserver.observe(main, { childList: true, subtree: true });
        mutationObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('load', scheduleUpdate, true);
    document.fonts?.ready.then(scheduleUpdate);
    document.documentElement.classList.add('has-community-scrollbars');
    scheduleUpdate();
})();
