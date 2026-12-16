// Home banner slideshow. Images that fail to load are skipped, so the banner works with one photo or several.
// To add or change photos, put them in frontend/img/ and list their file names in SOURCES below.
(function () {
    const hero = document.querySelector('#hero');
    if (!hero)
        return;
    const stage = hero.querySelector('.hero-slides');
    const dotsBox = hero.querySelector('.hero-dots');
    const SOURCES = [
        '/assets/img/durian-3597242_1920.jpg',
        '/assets/img/3093594-mountains-1624284_1920.jpg',
        '/assets/img/valiphotos-road-1072823.jpg'
    ];
    const INTERVAL = 6000;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const slides = [];
    let current = 0, timer = null, inView = false;
    const observer = new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting;
        start();
    });
    observer.observe(hero);
    function probe(src) {
        return new Promise(resolve => {
            const img = new Image();
            img.onload = () => resolve(src);
            img.onerror = () => resolve(null);
            img.src = src;
        });
    }
    function show(index) {
        current = index;
        slides.forEach((slide, i) => slide.classList.toggle('is-active', i === index));
        dotsBox.querySelectorAll('.hero-dot').forEach((dot, i) => {
            dot.classList.toggle('is-active', i === index);
            dot.setAttribute('aria-current', String(i === index));
        });
    }
    function stop() {
        clearInterval(timer);
        timer = null;
    }
    function start() {
        stop();
        if (slides.length > 1 && !reducedMotion.matches && !document.hidden && inView && !hero.hidden && !hero.matches(':hover'))
            timer = setInterval(() => show((current + 1) % slides.length), INTERVAL);
    }
    Promise.all(SOURCES.map(probe)).then(found => {
        for (const src of found) {
            if (!src)
                continue;
            const slide = document.createElement('div');
            slide.className = 'hero-slide';
            slide.style.backgroundImage = `url('${src}')`;
            stage.append(slide);
            slides.push(slide);
        }
        if (!slides.length)
            return;
        if (slides.length > 1) {
            slides.forEach((_, i) => {
                const dot = document.createElement('button');
                dot.type = 'button';
                dot.className = 'hero-dot';
                dot.setAttribute('aria-label', `第 ${i + 1} 张图片`);
                dot.addEventListener('click', () => {
                    show(i);
                    start();
                });
                dotsBox.append(dot);
            });
        }
        show(0);
        start();
    });
    hero.addEventListener('mouseenter', stop);
    hero.addEventListener('mouseleave', start);
    document.addEventListener('visibilitychange', () => document.hidden ? stop() : start());
})();
