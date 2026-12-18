(() => {
    'use strict';
    const dialog = document.getElementById('communityAvatarPreviewDialog');
    const backdrop = document.getElementById('communityAvatarPreviewBackdrop');
    const stage = document.getElementById('communityAvatarPreviewStage');
    const surface = document.getElementById('communityAvatarPreviewSurface');
    const image = document.getElementById('communityAvatarPreviewImage');
    const placeholder = document.getElementById('communityAvatarPreviewPlaceholder');
    const closeButton = document.getElementById('communityAvatarPreviewClose');
    if (!dialog || !backdrop || !stage || !surface || !image || !placeholder || !closeButton) return;

    const minZoom = 1;
    const pinchMinZoom = .5;
    const maxZoom = 5;
    const dismissThreshold = 120;
    const pointers = new Map();
    let zoom = minZoom;
    let panX = 0;
    let panY = 0;
    let dismissProgress = 0;
    let dismissDirection = 0;
    let dismissCancelled = false;
    let gesture = null;
    let hadMultiplePointers = false;
    let lastTap = null;
    let suppressBackdropUntil = 0;
    let ignoreNextClick = false;
    let closeTimer = 0;
    let settleTimer = 0;
    let returnFrame = 0;
    let ignoreClickTimer = 0;
    let returnFocus = null;

    const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    function applyTransform() {
        surface.style.setProperty('--account-avatar-zoom', zoom.toFixed(3));
        surface.style.setProperty('--account-avatar-pan-x', `${panX}px`);
        surface.style.setProperty('--account-avatar-pan-y', `${panY}px`);
        surface.style.setProperty('--account-avatar-dismiss-scale', (1 - .2 * dismissProgress).toFixed(3));
        surface.style.setProperty('--account-avatar-dismiss-gray', `${(50 * dismissProgress).toFixed(1)}%`);
        surface.style.setProperty('--account-avatar-dismiss-brightness', `${(100 - 50 * dismissProgress).toFixed(1)}%`);
    }
    function centerPoint() {
        const rect = stage.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    function cancelReturn() {
        if (returnFrame) cancelAnimationFrame(returnFrame);
        returnFrame = 0;
    }
    function resetState() {
        clearTimeout(settleTimer);
        clearTimeout(ignoreClickTimer);
        cancelReturn();
        settleTimer = ignoreClickTimer = 0;
        pointers.clear();
        gesture = null;
        hadMultiplePointers = false;
        lastTap = null;
        suppressBackdropUntil = 0;
        ignoreNextClick = false;
        zoom = minZoom;
        panX = panY = dismissProgress = dismissDirection = 0;
        dismissCancelled = false;
        dialog.classList.remove('is-closing', 'is-gesture-dragging', 'is-gesture-settling', 'is-gesture-dismissing', 'is-mouse-dragging');
        surface.classList.remove('is-zoom-animating');
        applyTransform();
    }
    function setZoomAt(nextZoom, x, y) {
        const next = clamp(nextZoom, minZoom, maxZoom);
        cancelReturn();
        if (next === zoom) return;
        const center = centerPoint();
        const ratio = next / zoom;
        if (next === minZoom) panX = panY = 0;
        else {
            panX = x - center.x - ratio * (x - center.x - panX);
            panY = y - center.y - ratio * (y - center.y - panY);
        }
        zoom = next;
        dismissProgress = 0;
        dismissDirection = 0;
        dismissCancelled = false;
        applyTransform();
    }
    function toggleZoomAt(x, y) {
        surface.classList.add('is-zoom-animating');
        surface.getBoundingClientRect();
        setZoomAt(zoom > minZoom ? minZoom : 2, x, y);
    }
    function returnToDefault(includeZoomed = false) {
        if ((!includeZoomed && zoom > minZoom) || (zoom === minZoom && !panX && !panY && !dismissProgress) || returnFrame) return;
        const startZoom = zoom;
        const startPanX = panX;
        const startPanY = panY;
        const startDismiss = dismissProgress;
        dismissDirection = 0;
        dismissCancelled = false;
        if (reducedMotion()) {
            zoom = minZoom; panX = panY = dismissProgress = 0; applyTransform(); return;
        }
        const started = performance.now();
        const animate = now => {
            const progress = clamp((now - started) / 220, 0, 1);
            const eased = 1 - Math.pow(1 - progress, 3);
            zoom = startZoom + (minZoom - startZoom) * eased;
            panX = startPanX * (1 - eased);
            panY = startPanY * (1 - eased);
            dismissProgress = startDismiss * (1 - eased);
            applyTransform();
            if (progress < 1) returnFrame = requestAnimationFrame(animate);
            else { returnFrame = 0; zoom = minZoom; panX = panY = dismissProgress = 0; applyTransform(); }
        };
        returnFrame = requestAnimationFrame(animate);
    }
    function closePreview() {
        if (!dialog.open || dialog.classList.contains('is-closing')) return;
        clearTimeout(closeTimer);
        if (reducedMotion()) { dialog.close(); return; }
        dialog.classList.add('is-closing');
        closeTimer = setTimeout(() => { closeTimer = 0; if (dialog.open) dialog.close(); }, 180);
    }
    function openPreview(button) {
        if (dialog.open) return;
        resetState();
        returnFocus = button;
        const avatar = button.querySelector('.community-profile-avatar');
        const avatarImage = avatar && avatar.querySelector('img');
        const src = avatarImage ? (avatarImage.currentSrc || avatarImage.src) : '';
        const initial = (avatar && avatar.textContent.trim()) || '•';
        if (src) { image.src = src; image.hidden = false; placeholder.hidden = true; }
        else { image.removeAttribute('src'); image.hidden = true; placeholder.textContent = initial; placeholder.hidden = false; }
        dialog.showModal();
        closeButton.focus({ preventScroll: true });
    }
    function startGesture() {
        const active = [...pointers.entries()].slice(0, 2);
        if (active.length >= 2) {
            const [a, b] = active.map(([, point]) => point);
            hadMultiplePointers = true;
            lastTap = null;
            gesture = { type: 'pinch', startDistance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), startMidpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, startZoom: zoom, startPanX: panX, startPanY: panY, center: centerPoint() };
        } else if (active.length === 1) {
            const [pointerId, point] = active[0];
            gesture = zoom > minZoom
                ? { type: 'pan', pointerId, startX: point.x, startY: point.y, startPanX: panX, startPanY: panY, moved: false }
                : (point.pointerType === 'touch' || point.pointerType === 'pen'
                    ? { type: 'swipe', pointerId, startX: point.x, startY: point.y, axis: null, moved: false }
                    : { type: 'click', pointerId, startX: point.x, startY: point.y, moved: false });
        } else gesture = null;
    }
    function updateDismiss(deltaY) {
        if (dismissCancelled) return;
        const direction = Math.sign(deltaY);
        if (!dismissDirection && direction) dismissDirection = direction;
        if (dismissDirection && direction && direction !== dismissDirection) {
            dismissCancelled = true; dismissProgress = 0; applyTransform(); return;
        }
        dismissProgress = Math.min(1, Math.abs(deltaY) / dismissThreshold);
        dialog.classList.remove('is-gesture-settling');
        dialog.classList.add('is-gesture-dragging');
        suppressBackdropUntil = Date.now() + 750;
        applyTransform();
    }
    function settleGesture() {
        dialog.classList.remove('is-gesture-dragging', 'is-gesture-dismissing');
        dialog.classList.add('is-gesture-settling');
        dismissProgress = dismissDirection = 0;
        dismissCancelled = false;
        applyTransform();
        if (zoom <= minZoom) returnToDefault();
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => { settleTimer = 0; dialog.classList.remove('is-gesture-settling'); }, 240);
    }
    function finishPointer(event, cancelled = false) {
        const point = pointers.get(event.pointerId);
        if (!point) return;
        const count = pointers.size;
        const current = gesture;
        const single = count === 1 && !hadMultiplePointers;
        const dx = event.clientX - (current?.startX ?? point.x);
        const dy = event.clientY - (current?.startY ?? point.y);
        const movement = Math.hypot(dx, dy);
        const touchTap = !cancelled && single && point.pointerType === 'touch' && movement <= 12;
        if (touchTap) {
            const now = Date.now();
            if (lastTap && now - lastTap.time <= 320 && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <= 32) {
                lastTap = null; suppressBackdropUntil = now + 750; toggleZoomAt(event.clientX, event.clientY);
            } else lastTap = { time: now, x: event.clientX, y: event.clientY };
        } else if (point.pointerType === 'touch' && movement > 12) lastTap = null;
        const verticalSwipe = current?.type === 'swipe' && current.axis === 'vertical';
        const shouldDismiss = !cancelled && !dismissCancelled && single && verticalSwipe && Math.abs(dy) >= dismissThreshold && Math.abs(dy) > Math.abs(dx) * 1.5;
        if (verticalSwipe) {
            lastTap = null;
            if (shouldDismiss) { dismissProgress = 1; dialog.classList.remove('is-gesture-dragging', 'is-gesture-settling'); dialog.classList.add('is-gesture-dismissing'); applyTransform(); closePreview(); }
            else settleGesture();
        } else if (dismissProgress > 0 || zoom < minZoom) settleGesture();
        if (point.pointerType === 'mouse' && current?.moved) {
            ignoreNextClick = true; clearTimeout(ignoreClickTimer);
            ignoreClickTimer = setTimeout(() => { ignoreNextClick = false; ignoreClickTimer = 0; }, 0);
        }
        pointers.delete(event.pointerId);
        if (!pointers.size) {
            gesture = null; hadMultiplePointers = false;
            if (dialog.open && !dialog.classList.contains('is-closing') && zoom <= minZoom) returnToDefault();
        } else if (hadMultiplePointers) gesture = null;
        else startGesture();
    }

    document.addEventListener('click', event => {
        const button = event.target instanceof Element ? event.target.closest('.community-profile-avatar-trigger') : null;
        if (!button) return;
        openPreview(button);
    });
    closeButton.addEventListener('click', closePreview);
    image.addEventListener('error', () => { image.hidden = true; placeholder.hidden = false; });
    backdrop.addEventListener('click', event => {
        if (event.target === backdrop && Date.now() >= suppressBackdropUntil) closePreview();
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); closePreview(); });
    dialog.addEventListener('close', () => {
        clearTimeout(closeTimer); closeTimer = 0; resetState();
        image.removeAttribute('src'); image.hidden = true; placeholder.hidden = false;
        if (returnFocus && returnFocus.isConnected && document.activeElement === returnFocus) returnFocus.blur();
        returnFocus = null;
    });
    surface.addEventListener('transitionend', event => {
        if (event.target === surface && event.propertyName === 'transform') surface.classList.remove('is-zoom-animating');
    });
    surface.addEventListener('click', event => {
        if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches || event.detail === 0) return;
        if (ignoreNextClick) { ignoreNextClick = false; clearTimeout(ignoreClickTimer); ignoreClickTimer = 0; return; }
        toggleZoomAt(event.clientX, event.clientY);
    });
    dialog.addEventListener('wheel', event => {
        if (!dialog.open || event.target.closest('.account-avatar-preview-toolbar') || !event.deltaY) return;
        event.preventDefault();
        const amount = Math.min(4, Math.abs(event.deltaY) / 100);
        const factor = Math.pow(1.15, (event.deltaY < 0 ? 1 : -1) * amount);
        const nextZoom = clamp(zoom * factor, minZoom, maxZoom);
        if (nextZoom === zoom) return;
        surface.classList.add('is-zoom-animating'); surface.getBoundingClientRect();
        setZoomAt(nextZoom, event.clientX, event.clientY);
    }, { passive: false });
    stage.addEventListener('pointerdown', event => {
        if (!dialog.open || (event.pointerType === 'mouse' && event.button !== 0)) return;
        clearTimeout(settleTimer); cancelReturn(); settleTimer = 0;
        dialog.classList.remove('is-gesture-settling'); surface.classList.remove('is-zoom-animating');
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, pointerType: event.pointerType });
        if (pointers.size >= 2) { dismissProgress = dismissDirection = 0; dismissCancelled = false; dialog.classList.remove('is-gesture-dragging'); applyTransform(); }
        startGesture();
    });
    window.addEventListener('pointermove', event => {
        if (!pointers.has(event.pointerId) || !dialog.open) return;
        const previous = pointers.get(event.pointerId);
        pointers.set(event.pointerId, { ...previous, x: event.clientX, y: event.clientY });
        const current = gesture;
        if (current?.type === 'pinch' && pointers.size >= 2) {
            const points = [...pointers.values()].slice(0, 2);
            const distance = Math.max(1, Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y));
            const midpointX = (points[0].x + points[1].x) / 2;
            const midpointY = (points[0].y + points[1].y) / 2;
            const nextZoom = clamp(current.startZoom * distance / current.startDistance, pinchMinZoom, maxZoom);
            const ratio = nextZoom / current.startZoom;
            const center = current.center;
            const startRecenter = clamp((current.startZoom - pinchMinZoom) / (minZoom - pinchMinZoom), 0, 1);
            const normalizedStartPanX = startRecenter > 0 ? current.startPanX / startRecenter : 0;
            const normalizedStartPanY = startRecenter > 0 ? current.startPanY / startRecenter : 0;
            const recenter = clamp((nextZoom - pinchMinZoom) / (minZoom - pinchMinZoom), 0, 1);
            const rawX = midpointX - center.x - ratio * (current.startMidpoint.x - center.x - normalizedStartPanX);
            const rawY = midpointY - center.y - ratio * (current.startMidpoint.y - center.y - normalizedStartPanY);
            panX = rawX * recenter; panY = rawY * recenter; zoom = nextZoom; dismissProgress = 0; applyTransform();
        } else if (current?.type === 'pan' && pointers.size === 1 && current.pointerId === event.pointerId) {
            const dx = event.clientX - current.startX; const dy = event.clientY - current.startY;
            if (Math.hypot(dx, dy) >= 4) { current.moved = true; if (previous.pointerType === 'mouse') dialog.classList.add('is-mouse-dragging'); }
            panX = current.startPanX + dx; panY = current.startPanY + dy; applyTransform();
        } else if (current?.type === 'swipe' && pointers.size === 1 && current.pointerId === event.pointerId) {
            const dx = event.clientX - current.startX; const dy = event.clientY - current.startY;
            if (!current.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 6) {
                if (Math.abs(dx) > Math.abs(dy) * 1.25) current.axis = 'horizontal';
                else if (Math.abs(dy) > Math.abs(dx) * 1.5) current.axis = 'vertical';
            }
            if (current.axis) current.moved = true;
            if (current.axis === 'vertical') updateDismiss(dy);
        } else if (current?.type === 'click' && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) >= 4) current.moved = true;
    }, true);
    window.addEventListener('pointerup', event => finishPointer(event), true);
    window.addEventListener('pointercancel', event => finishPointer(event, true), true);
    window.addEventListener('blur', () => {
        if (!dialog.open) return;
        pointers.clear(); gesture = null; hadMultiplePointers = false;
        if (dismissProgress > 0 || zoom < minZoom || (zoom === minZoom && (panX || panY))) settleGesture();
    });
})();
