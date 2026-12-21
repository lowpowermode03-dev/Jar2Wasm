// Structured Java API compatibility database.
//
// Every rule maps an internal-name prefix (e.g. "java/util/concurrent/") to a
// support status for each conversion backend this platform knows about:
//
//   - "native"   — the built-in Jar2Wasm bytecode translator (strategy B).
//   - "teavm"    — upstream TeaVM's classlib (NOT bundled here: TeaVM needs a
//                  JVM at compile time, so it cannot run in this browser tab;
//                  the column records what TeaVM would cover if you run its
//                  CLI locally and feed the resulting .wasm back into
//                  strategy C).
//
// Statuses:
//   "translated"  — implemented in the backend's classlib/runtime.
//   "hosted"      — provided by the host environment (JS interop / host calls).
//   "unsupported" — known to be unavailable; using it blocks conversion.
//
// The database is consulted by the analyzer (findings), the UI API panel, and
// the backend selector. It is deliberately conservative: when unsure, a rule
// says "unsupported" rather than over-promising.

export type SupportStatus = "translated" | "hosted" | "unsupported";

export interface ApiDbEntry {
  /** Internal-name prefix, e.g. "java/util/concurrent/". Segment-aware. */
  prefix: string;
  label: string;
  native: SupportStatus;
  teavm: SupportStatus;
  note: string;
  /** Browser-side alternative, when a legitimate one exists. */
  replacement?: string;
}

export const API_DATABASE: ApiDbEntry[] = [
  // --- unsupported everywhere in a browser tab -------------------------------
  { prefix: "java/lang/reflect/", label: "Reflection", native: "unsupported", teavm: "unsupported",
    note: "Dynamic class loading/member access is outside both subsets; neither backend can synthesize arbitrary reflected members in the browser." },
  { prefix: "java/lang/invoke/", label: "Method handles / invokedynamic (non-string-concat)", native: "unsupported", teavm: "unsupported",
    note: "Only StringConcatFactory invokedynamic is translated natively. LambdaMetafactory/metafactory bootstraps are not supported." },
  { prefix: "java/lang/Thread", label: "Threads", native: "unsupported", teavm: "unsupported",
    note: "Execution is single-threaded. Thread creation, sleep/join semantics and locks have no honest browser equivalent here." },
  { prefix: "java/lang/ProcessBuilder", label: "Process execution", native: "unsupported", teavm: "unsupported",
    note: "Spawning OS processes is impossible in the browser sandbox.", replacement: "Perform the work in-process with portable Java APIs." },
  { prefix: "java/lang/Runtime", label: "Runtime (exec / loadLibrary / shutdown hooks)", native: "unsupported", teavm: "unsupported",
    note: "Runtime.exec, Runtime.loadLibrary and shutdown hooks cannot run in a browser tab." },
  { prefix: "java/lang/ClassLoader", label: "ClassLoader", native: "unsupported", teavm: "unsupported",
    note: "Custom class loading is outside the translated subset; classes must be present in the uploaded package." },
  { prefix: "sun/", label: "Internal APIs (sun.*)", native: "unsupported", teavm: "unsupported",
    note: "Internal JDK APIs have no stable WASM equivalent." },
  { prefix: "jdk/", label: "Internal APIs (jdk.*)", native: "unsupported", teavm: "unsupported",
    note: "Internal JDK APIs have no stable WASM equivalent." },
  { prefix: "com/sun/", label: "Internal APIs (com.sun.*)", native: "unsupported", teavm: "unsupported",
    note: "Internal JDK APIs have no stable WASM equivalent." },

  // --- GUI / desktop ----------------------------------------------------------
  { prefix: "java/awt/Point", label: "AWT value class (Point)", native: "hosted", teavm: "hosted",
    note: "Point (and Point2D) geometry/state is implemented, including x/y fields. It is a pure value type with no device dependency." },
  { prefix: "java/awt/Dimension", label: "AWT value class (Dimension)", native: "hosted", teavm: "hosted",
    note: "Dimension (and Dimension2D) size/state is implemented, including width/height fields." },
  { prefix: "java/awt/AWTException", label: "AWTException type", native: "hosted", teavm: "hosted",
    note: "AWTException exists as a throwable type; the headless Robot implementation never raises it (blank screen capture)." },
  { prefix: "java/awt/image/BufferedImage", label: "BufferedImage (headless)", native: "hosted", teavm: "hosted",
    note: "In-memory pixel buffer with getRGB/setRGB (single + array), raster/color-model shells, createGraphics drawing, and scaled copies. TYPE_* constants are implemented." },
  { prefix: "java/awt/Canvas", label: "Canvas (headless)", native: "hosted", teavm: "hosted",
    note: "Canvas/Component/Container state: bounds, size, location, colors, font string, children, BorderLayout-aware layout. Paint calls rasterize into an internal surface readable via getGraphics/getRGB-like accessors." },
  { prefix: "java/awt/Graphics", label: "Graphics (headless raster)", native: "hosted", teavm: "hosted",
    note: "Rasterizer subset: lines, rects, ovals, arcs, polygons, drawImage with clipping/translation/color. Text drawing is a no-op (no font rasterizer); 2D transforms are accepted but not applied." },
  { prefix: "java/awt/Color", label: "Color values", native: "hosted", teavm: "hosted",
    note: "RGB/HSL/HSB construction, named-color decode, getColor system palette, brighter/darker, equals/hashCode/toString." },
  { prefix: "java/awt/Rectangle", label: "Rectangle values", native: "hosted", teavm: "hosted",
    note: "Full geometry: contains/intersects/union/intersection/grow/translate/add, 2D double getters, toString." },
  { prefix: "java/awt/Insets", label: "Insets values", native: "hosted", teavm: "hosted",
    note: "top/left/bottom/right fields plus clone/equals/hashCode/toString." },
  { prefix: "java/awt/geom/AffineTransform", label: "AffineTransform values", native: "hosted", teavm: "hosted",
    note: "Full 2D affine math in guest memory: rotate/scale/shear/translate/concatenate/pre-multiply/invert/determinant/createInverse." },
  { prefix: "java/awt/MouseInfo", label: "MouseInfo (headless)", native: "hosted", teavm: "hosted",
    note: "getPointerInfo/getNumberOfButtons report a static pointer at (0,0) on device 0." },
  { prefix: "java/awt/PointerInfo", label: "PointerInfo (headless)", native: "hosted", teavm: "hosted",
    note: "Location (0,0) and device number 0." },
  { prefix: "java/awt/Robot", label: "Robot (headless)", native: "hosted", teavm: "hosted",
    note: "createScreenCapture returns a blank (all-zero) BufferedImage of the requested bounds; getPixelColor returns black; mouse/key/wheel calls are no-ops." },
  { prefix: "java/awt/BorderLayout", label: "BorderLayout", native: "hosted", teavm: "hosted",
    note: "hgap/vgap state and the nine region constraint constants; Container layout() honors NORTH/SOUTH/EAST/WEST/CENTER placement." },
  { prefix: "java/awt/Graphics2D", label: "Graphics2D (surface)", native: "hosted", teavm: "hosted",
    note: "Transform/stroke/hint/composite/paint/shape setters are accepted no-ops on the Graphics rasterizer; draw(Shape)/fill(Shape) rasterize Rectangle/Ellipse2D/Polygon-style geometry when present." },
  { prefix: "java/awt/", label: "AWT (rest)", native: "unsupported", teavm: "hosted",
    note: "The headless subset above covers BufferedImage, Canvas, Graphics, Color, Rectangle, Insets, AffineTransform, MouseInfo, PointerInfo, Robot and BorderLayout. Remaining AWT (windows/frames, listeners/events, fonts/text, Desktop/TrayIcon) is unsupported. TeaVM's web backend emulates a small AWT subset on canvas/JsInterop; it is not bundled here.",
    replacement: "Use the headless subset types listed above, or rebuild the UI in HTML/Canvas." },
  { prefix: "javax/swing/JOptionPane", label: "JOptionPane (headless)", native: "hosted", teavm: "unsupported",
    note: "show*Dialog methods return headless defaults (YES_OPTION, empty input string, 0) without showing UI; option/message/icon type state is stored." },
  { prefix: "javax/swing/UIManager", label: "UIManager (headless)", native: "hosted", teavm: "unsupported",
    note: "Key/value store for look-and-feel defaults (get/put with unboxing), defaults table shell, Metal/Nimbus look-and-feel info rows." },
  { prefix: "javax/swing/JFileChooser", label: "JFileChooser (headless)", native: "hosted", teavm: "unsupported",
    note: "Selected/current file, filter, selection mode, multi-selection, title and approve/cancel dialog buttons. showOpenDialog/showSaveDialog return CANCEL_OPTION with no file selected unless user code set one." },
  { prefix: "javax/swing/filechooser/FileNameExtensionFilter", label: "FileNameExtensionFilter", native: "hosted", teavm: "unsupported",
    note: "Extension-acceptance filtering with directory acceptance, getExtensions/getDescription." },
  { prefix: "javax/swing/SwingUtilities", label: "SwingUtilities (headless)", native: "hosted", teavm: "unsupported",
    note: "invokeLater/invokeAndWait run the Runnable synchronously (single-threaded runtime); isEventDispatchThread is always true; coordinate conversion is identity; updateComponentTreeUI is a no-op." },
  { prefix: "javax/swing/", label: "Swing (rest)", native: "unsupported", teavm: "unsupported",
    note: "The headless subset above covers JOptionPane, UIManager, JFileChooser, FileNameExtensionFilter and SwingUtilities. Other Swing widgets/toolkits are not emulated.",
    replacement: "Use the headless subset types listed above, or reimplement the UI in HTML/Canvas." },
  { prefix: "javafx/", label: "JavaFX", native: "unsupported", teavm: "unsupported",
    note: "JavaFX has no browser-tab equivalent in these backends.",
    replacement: "Reimplement the UI in HTML/Canvas." },
  { prefix: "org/eclipse/swt/", label: "SWT", native: "unsupported", teavm: "unsupported",
    note: "SWT wraps native widgets directly; not portable to the browser." },

  // --- IO / filesystem / networking ------------------------------------------
  { prefix: "java/io/File", label: "java.io.File / file streams", native: "hosted", teavm: "unsupported",
    note: "File, FileInputStream, FileOutputStream and RandomAccessFile run against an in-memory virtual file system inside the generated app (writes, seeks and length queries work; nothing touches the host disk and the FS resets when the page reloads).",
    replacement: "For persistence, export bytes from the app and use the File System Access API or downloads; the VFS itself is ephemeral." },
  { prefix: "java/nio/file/", label: "NIO filesystem (java.nio.file)", native: "unsupported", teavm: "unsupported",
    note: "Path/Files APIs assume a POSIX/Windows filesystem; not available in the browser." },
  { prefix: "java/nio/", label: "NIO buffers/channels", native: "unsupported", teavm: "hosted",
    note: "ByteBuffer/channels are not in the native subset. TeaVM emulates common buffer types; channels remain limited.",
    replacement: "byte[]/char[] arrays and ByteArray streams cover most in-memory cases." },
  { prefix: "java/net/URL", label: "URL value semantics", native: "hosted", teavm: "hosted",
    note: "URL parsing (protocol/host/port/path/query/ref/userInfo), relative resolution, toString/toExternalForm, equals/hashCode/sameFile are implemented. openStream()/openConnection() perform live HTTP over synchronous XHR (the page CORS policy applies; HTTP >= 400 raises FileNotFoundException on read)." },
  { prefix: "java/net/", label: "Networking (HTTP + socket gateway)", native: "hosted", teavm: "hosted",
    note: "HTTP (URL.openStream, URLConnection/HttpURLConnection) runs over synchronous XHR. Client java.net.Socket/InetAddress run through the long-poll socket gateway \u2014 the free hosted gateway is the default for everyone (zero setup), with local gateway/socket-gateway.mjs or your own gateway/vercel + gateway/supabase deployment as overrides in Config \u2192 Networking \u2014 because browsers have no blocking TCP and async WebSocket cannot deliver while run() blocks. ServerSocket/UDP are not bridged.",
    replacement: "Raw TCP already works via the default hosted socket gateway; switch to a local/self-hosted gateway in Config \u2192 Networking for loopback targets or privacy. HTTP needs only a CORS-reachable URL." },
  { prefix: "java/io/ObjectInputStream", label: "Java serialization (streams, subset)", native: "hosted", teavm: "unsupported",
    note: "Reads the real Java serialization wire format (AC ED header, TC_OBJECT/CLASSDESC/STRING/ARRAY/REFERENCE) for plain data classes in the converted set: primitives, Strings, boxed types, arrays and nested objects. Custom readObject/readResolve, enums and Externalizable are outside the subset." },
  { prefix: "java/io/ObjectOutputStream", label: "Java serialization (streams, subset)", native: "hosted", teavm: "unsupported",
    note: "Writes the real Java serialization wire format for plain data classes in the converted set (field layout from translator serial metadata). Custom writeObject and enums are outside the subset; streams are byte-compatible enough to round-trip through this runtime and through a real JVM for plain classes." },
  { prefix: "java/io/Serializable", label: "Serializable marker", native: "hosted", teavm: "unsupported",
    note: "Marker interface honored by the serialization subset: classes with serializable fields round-trip through ObjectOutputStream/ObjectInputStream." },
  { prefix: "java/io/", label: "java.io (in-memory subset)", native: "hosted", teavm: "translated",
    note: "ByteArray/String streams, BufferedReader and PrintWriter are translated. File-backed streams are covered by the java/io/File* rules above." },

  // --- collections / concurrency ---------------------------------------------
  { prefix: "java/util/concurrent/", label: "Concurrency utilities", native: "unsupported", teavm: "hosted",
    note: "Executors, locks, atomics and concurrent collections assume threads. TeaVM provides single-threaded-friendly subsets of some utilities; the native translator rejects them.",
    replacement: "Single-threaded sequential code, or a Web Worker redesign (application-level)." },
  { prefix: "java/util/", label: "java.util collections & helpers", native: "hosted", teavm: "translated",
    note: "List/Map/Set families, iterators, Arrays/Collections/Objects, Random, StringTokenizer and Optional are translated. Date/Calendar and regex have their own rules below (longest prefix wins)." },
  { prefix: "java/util/Date", label: "java.util.Date", native: "unsupported", teavm: "hosted",
    note: "java.util.Date/Calendar are not in the native subset; System.currentTimeMillis()/nanoTime() are. TeaVM emulates Date." },
  { prefix: "java/util/Calendar", label: "Calendar / TimeZone", native: "unsupported", teavm: "hosted",
    note: "Calendar/GregorianCalendar/TimeZone are not in the native subset. TeaVM emulates common cases." },
  { prefix: "java/util/regex/", label: "Regular expressions", native: "unsupported", teavm: "hosted",
    note: "java.util.regex.Pattern/Matcher are not translated natively. TeaVM bridges Pattern to the JS RegExp engine.",
    replacement: "Keep patterns simple and run them through a TeaVM build, or hand-roll the matcher." },
  { prefix: "java/time/", label: "Date & time (java.time)", native: "unsupported", teavm: "hosted",
    note: "java.time (LocalDate, Instant, formaters) is not in the native subset. TeaVM's classlib includes a java.time emulation.",
    replacement: "Epoch-millis arithmetic with System.currentTimeMillis(), or a local TeaVM build re-packaged via strategy C." },
  { prefix: "java/text/", label: "Text formatting (java.text)", native: "unsupported", teavm: "unsupported",
    note: "DateFormat/NumberFormat/MessageFormat locale machinery is not reproduced by either backend here.",
    replacement: "Format numbers/dates manually (StringBuilder) or via JS Intl in a host bridge (application-level)." },

  // --- data / misc -------------------------------------------------------------
  { prefix: "java/sql/", label: "JDBC (java.sql)", native: "unsupported", teavm: "unsupported",
    note: "JDBC drivers talk to servers over sockets/JNI; no driver runs in a browser tab.",
    replacement: "An embedded WASM SQLite build or a remote HTTP API." },
  { prefix: "javax/sql/", label: "JDBC (javax.sql)", native: "unsupported", teavm: "unsupported",
    note: "See java.sql." },
  { prefix: "javax/", label: "javax.* (general)", native: "unsupported", teavm: "unsupported",
    note: "javax packages beyond the translated subset (persistence, annotation, XML, management…) are not supported. Specific translated ones (none currently) would get their own longer-prefix rule." },
  { prefix: "java/beans/", label: "JavaBeans introspection", native: "unsupported", teavm: "unsupported",
    note: "Bean introspection is reflection-adjacent and unsupported." },
  { prefix: "java/lang/", label: "java.lang core", native: "hosted", teavm: "translated",
    note: "String/StringBuilder, wrappers, Math, Throwable and the bundled classlib surface are translated. Per-method coverage still decides: unsupported members are refused by the coverage stage, never silently stubbed." },
  { prefix: "java/math/", label: "BigInteger / BigDecimal", native: "hosted", teavm: "translated",
    note: "BigInteger is translated with exact semantics. BigDecimal is not in the native subset (coverage refuses it)." },
  { prefix: "java/security/", label: "Security / crypto providers", native: "unsupported", teavm: "unsupported",
    note: "Provider-based cryptography (MessageDigest factories, KeyStore, SecureRandom from providers) is not reproduced; browsers offer WebCrypto instead.",
    replacement: "WebCrypto via JS interop (application-level), or a pure-Java implementation bundled in the JAR." },
];

function matchesPrefix(name: string, prefix: string): boolean {
  if (prefix.endsWith("/")) return name.startsWith(prefix);
  return name === prefix || name.startsWith(prefix + "/") || name.startsWith(prefix + "$");
}

/** Longest-prefix classification of an internal class name. */
export function classifyApi(internalName: string): ApiDbEntry | null {
  let best: ApiDbEntry | null = null;
  for (const e of API_DATABASE) {
    if (matchesPrefix(internalName, e.prefix)) {
      if (!best || e.prefix.length > best.prefix.length) best = e;
    }
  }
  return best;
}

export interface ApiSupportSummary {
  translated: number;
  hosted: number;
  unsupported: number;
  unknown: number;
  total: number;
  /** Distinct unsupported areas with reference counts, worst first. */
  unsupportedAreas: { label: string; count: number; prefix: string; replacement?: string }[];
}

/** Summarize support over a set of referenced internal class names. */
export function summarizeApiSupport(names: Iterable<string>): ApiSupportSummary {
  const unique = new Set(names);
  const byArea = new Map<string, { label: string; count: number; prefix: string; replacement?: string }>();
  let translated = 0, hosted = 0, unsupported = 0, unknown = 0;
  for (const name of unique) {
    const e = classifyApi(name);
    if (!e) { unknown++; continue; }
    if (e.native === "translated") translated++;
    else if (e.native === "hosted") hosted++;
    else {
      unsupported++;
      const cur = byArea.get(e.label) ?? { label: e.label, count: 0, prefix: e.prefix, replacement: e.replacement };
      cur.count++;
      byArea.set(e.label, cur);
    }
  }
  return {
    translated, hosted, unsupported, unknown,
    total: unique.size,
    unsupportedAreas: [...byArea.values()].sort((a, b) => b.count - a.count),
  };
}
