/*
 * IBM Plex Sans KR (Hangul fallback for --font-sans). Korean copy appears only in the
 * Experiments and Analytics views, so their lazy chunks import this module instead of main.tsx:
 * the ~230 kB of @font-face rules stay off the critical CSS of the Simulation view.
 */
import '@fontsource/ibm-plex-sans-kr/400.css'
import '@fontsource/ibm-plex-sans-kr/500.css'
import '@fontsource/ibm-plex-sans-kr/600.css'
