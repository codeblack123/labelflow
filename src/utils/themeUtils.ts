export type ThemeName = 'Biru Tua' | 'Pink' | 'Orange' | 'Hijau Muda' | 'Hijau Tua' | 'Biru Muda' | 'Kuning' | 'Cokelat' | 'Ungu' | 'Hitam' | 'Abu Abu' | 'Merah';

export const THEMES: Record<ThemeName, Record<number, string>> = {
    'Biru Tua': { // blue / indigo
        50: '239 246 255',
        100: '219 234 254',
        200: '191 219 254',
        300: '147 197 253',
        400: '96 165 250',
        500: '59 130 246',
        600: '37 99 235',
        700: '29 78 216',
        800: '30 64 175',
        900: '30 58 138',
        950: '15 23 42'
    },
    'Pink': { // pink / rose
        50: '253 242 248',
        100: '252 231 243',
        200: '251 207 232',
        300: '249 168 212',
        400: '244 114 182',
        500: '236 72 153',
        600: '219 39 119',
        700: '190 24 93',
        800: '157 23 77',
        900: '131 24 67',
        950: '76 5 35'
    },
    'Orange': { // orange / amber
        50: '255 247 237',
        100: '255 237 213',
        200: '254 215 170',
        300: '253 186 116',
        400: '251 146 60',
        500: '249 115 22',
        600: '234 88 12',
        700: '194 65 12',
        800: '154 52 18',
        900: '124 45 18',
        950: '67 20 7'
    },
    'Hijau Muda': { // emerald
        50: '236 253 245',
        100: '209 250 229',
        200: '167 243 208',
        300: '110 231 183',
        400: '52 211 153',
        500: '16 185 129',
        600: '5 150 105',
        700: '4 120 87',
        800: '6 95 70',
        900: '6 78 59',
        950: '2 44 34'
    },
    'Hijau Tua': { // green
        50: '240 253 244',
        100: '220 252 231',
        200: '187 247 208',
        300: '134 239 172',
        400: '74 222 128',
        500: '34 197 94',
        600: '22 163 74',
        700: '21 128 61',
        800: '22 101 52',
        900: '20 83 45',
        950: '5 46 22'
    },
    'Biru Muda': { // sky
        50: '240 249 255',
        100: '224 242 254',
        200: '186 230 253',
        300: '125 211 252',
        400: '56 189 248',
        500: '14 165 233',
        600: '2 132 199',
        700: '3 105 161',
        800: '7 89 133',
        900: '12 74 110',
        950: '8 47 73'
    },
    'Kuning': { // yellow / gold
        50: '254 252 232',
        100: '254 249 195',
        200: '254 240 138',
        300: '253 224 71',
        400: '250 204 21',
        500: '234 179 8',
        600: '202 138 4',
        700: '161 98 7',
        800: '133 77 14',
        900: '113 63 18',
        950: '66 32 6'
    },
    'Cokelat': { // amber / warm brown
        50: '255 251 235',
        100: '254 243 199',
        200: '253 230 138',
        300: '252 211 77',
        400: '251 191 36',
        500: '245 158 11',
        600: '217 119 6',
        700: '180 83 9',
        800: '146 64 14',
        900: '120 53 15',
        950: '69 26 3'
    },
    'Ungu': { // purple / violet
        50: '250 245 255',
        100: '243 232 255',
        200: '233 213 255',
        300: '216 180 254',
        400: '192 132 252',
        500: '168 85 247',
        600: '147 51 234',
        700: '126 34 206',
        800: '107 33 168',
        900: '88 28 135',
        950: '59 7 100'
    },
    'Hitam': { // dark onyx
        50: '250 250 250',
        100: '244 244 245',
        200: '228 228 231',
        300: '212 212 216',
        400: '161 161 170',
        500: '113 113 122',
        600: '82 82 91',
        700: '63 63 70',
        800: '39 39 42',
        900: '24 24 27',
        950: '9 9 11'
    },
    'Abu Abu': { // slate neutral
        50: '248 250 252',
        100: '241 245 249',
        200: '226 232 240',
        300: '203 213 225',
        400: '148 163 184',
        500: '100 116 139',
        600: '71 85 105',
        700: '51 65 85',
        800: '30 41 59',
        900: '15 23 42',
        950: '2 6 23'
    },
    'Merah': { // red / crimson
        50: '254 242 242',
        100: '254 226 226',
        200: '254 202 202',
        300: '252 165 165',
        400: '248 113 113',
        500: '239 68 68',
        600: '220 38 38',
        700: '185 28 28',
        800: '153 27 27',
        900: '127 29 29',
        950: '69 10 10'
    }
};

export type ColorMode = 'light' | 'dark';

export const getSavedColorMode = (): ColorMode => {
    if (typeof window === 'undefined') return 'light';
    const saved = localStorage.getItem('app_color_mode');
    return saved === 'dark' ? 'dark' : 'light';
};

export const applyColorMode = (mode: ColorMode) => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (mode === 'dark') {
        root.classList.add('dark');
    } else {
        root.classList.remove('dark');
    }
    root.setAttribute('data-color-mode', mode);
    root.style.colorScheme = mode;
    localStorage.setItem('app_color_mode', mode);
    window.dispatchEvent(new CustomEvent('colormodechange', { detail: mode }));
};

export const applyTheme = (themeName: ThemeName | string) => {
    const themeStr = (THEMES[themeName as ThemeName] ? themeName : 'Biru Tua') as ThemeName;
    const colors = THEMES[themeStr];

    const root = document.documentElement;
    Object.entries(colors).forEach(([shade, rgbValue]) => {
        root.style.setProperty(`--theme-${shade}`, rgbValue);
    });

    // Set primary variables for dynamic css matching
    root.style.setProperty('--primary', `rgb(${colors[600]})`);
    root.style.setProperty('--primary-hover', `rgb(${colors[700]})`);
    root.style.setProperty('--primary-light', `rgb(${colors[50]})`);
    root.style.setProperty('--primary-border', `rgb(${colors[200]})`);
    root.setAttribute('data-theme', themeStr);

    localStorage.setItem('app_theme', themeStr);
    window.dispatchEvent(new Event('themechange'));
};
