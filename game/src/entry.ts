if (new URLSearchParams(location.search).has('desktop')) void import('./desktop.ts');
else void import('./main.ts');

