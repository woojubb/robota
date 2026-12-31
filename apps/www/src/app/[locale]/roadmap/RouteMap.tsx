/** The solid trail reaches the pin. Dashes leave the route ahead open. */
export function RouteMap() {
  return (
    <svg
      className="routeMapArt"
      viewBox="0 0 450 228"
      fill="none"
      stroke="#202838"
      strokeWidth="2.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <g stroke="currentColor" strokeWidth="1.5" opacity=".45">
        <path d="M9 106h16m-8-8v16M293 36h14m-7-7v14M411 190h16m-8-8v16M102 202h10m-5-5v10" />
        <path d="M17 155 60 56l63-17m149 26 52 22 48-15m61 39-32 68-136 42-80-29" strokeDasharray="3 6" />
      </g>
      <path d="m14 193 127-35 121 45 130-40 46-100v5l-46 100-130 40-121-45-127 35z" fill="#202838" />
      <path d="m14 193 46-100 127-35 121 45 130-40-46 100-130 40-121-45z" fill="#fdfdfb" />
      <path d="m187 58 121 45-46 100-121-45z" fill="#c6d2e5" />
      <g stroke="none">
        <path fill="#eef3fc" d="m25 182 39-84 119-31-39 84z" />
        <path fill="#bfcef0" d="m183 67 121 44-39 85-121-45z" />
        <path fill="#dce8fc" d="m304 111 121-37-38 83-122 39z" />
      </g>
      <g stroke="#809cd2" strokeWidth="1.3">
        <path d="M68 96c-8 33 26 27 45 17s16-29 51-41M83 93c-9 26 9 20 24 13s15-21 34-28" />
        <path d="M36 159c28 12 40-21 67-18 34 3 25-25 58-28M32 168c39 12 37-21 72-18 25 3 33-23 52-25M78 167c22-16 26-3 51-13" />
        <path d="M158 121c17-1 35 14 25 28-3 5-18 6-26 7m-1-25c17 0 23 16-8 18m112-54c1 22-10 34 10 38 6 1 16 0 24-3m-21-30c-7 27 5 27 25 21" />
        <path d="M196 170c34-42 60-16 82-3M208 175c30-31 51-4 65 1M220 179c17-16 34-5 46 8M232 184q7-5 18 6" />
        <path d="M286 152c19-3 23-21 30-33 5-8 17-13 24-19M281 162c33-6 31-31 45-41s31-8 40-29M273 179c17-10 47-4 66-28 20-23 42 7 66-34M295 186c29-2 36-18 61-31 13-7 29 4 39-15M336 172q13-13 39-11" />
      </g>
      <path d="m55 119 118-31 121 44 121-37M45 140l118-31 121 44 121-37M35 161l118-31 121 44 121-37M104 88l-39 84m79-95-39 84m119-79-39 84m79-69-39 84m119-82-39 84m80-97-39 85" stroke="#475b89" opacity=".22" strokeWidth="1" />
      <path d="m187 58-46 100m167-55-46 100" strokeWidth="1.7" />
      <g stroke="#2342ad" strokeWidth="4.5">
        <path d="M68 145c15-30 56 1 66-33 5-14 19-18 32-9 16 12-8 19 7 30 8 7 25-2 42 3" />
        <path d="M215 136c41 3 40 40 72 24s9-34 34-44c23-9 22 13 45 9" strokeDasharray="6 9" />
      </g>
      <ellipse cx="68" cy="145" rx="11" ry="7.5" fill="#fdfdfb" />
      <ellipse cx="68" cy="145" rx="4" ry="2.5" fill="#202838" stroke="none" />
      <ellipse cx="366" cy="125" rx="10" ry="5" fill="#fdfdfb" />
      <path d="M366 125V26" strokeWidth="3.5" />
      <path d="M366 32c21-16 36 9 62-8l-9 19 9 10c-26 18-41-8-62 8Z" fill="#ffc563" />
      <path d="M376 33c14-3 26 11 41 1" stroke="#fff6dd" strokeWidth="3" />
      <circle cx="366" cy="25" r="4.5" fill="#fdfdfb" />
      <ellipse cx="215" cy="136" rx="20" ry="8" fill="#fdfdfb" />
      <ellipse cx="215" cy="136" rx="11" ry="4" fill="#202838" stroke="none" />
      <g strokeWidth="2">
        <path d="M78 109V83m23 21V68" />
        <path d="m78 77-10 23h20Z" fill="#7299fc" />
        <path d="M101 60 88 94h26Z" fill="#2444ad" stroke="none" />
        <path d="m101 60v34H88Z" fill="#88aaff" stroke="none" />
        <path d="M101 60 88 94h26Z" />
      </g>
      <g className="routeMapPin" strokeWidth="3">
        <path fill="#19378e" d="M215 136c-17-29-33-45-34-77a41 41 0 1 1 82 0c0 27-20 51-41 77Z" />
        <path fill="#3455e5" d="M215 136c-21-28-41-52-41-79a41 41 0 0 1 82 0c0 27-20 51-41 79Z" />
        <path d="M184 59a30 30 0 0 1 25-32" stroke="#93b4ff" strokeWidth="5" />
        <circle cx="215" cy="57" r="17" fill="#202838" />
        <path d="M218 41a16 16 0 0 0 0 32 16.5 16.5 0 0 0 0-32" fill="#fdfdfb" stroke="none" />
      </g>
      <path d="M151 56h-17m27-17-14-8m126 10 10-8" strokeWidth="3" stroke="#e69425" />
    </svg>
  );
}
