// Java bytecode -> WebAssembly translator.
//
// Translates a *defined subset* of JVM bytecode (JVMS §6) into a real,
// self-contained WebAssembly module. The translation model:
//   - JVM locals + operand stack are spilled into uniform 8-byte slots in
//     linear memory (one frame per call, allocated from a bump stack
//     pointer stored at address 0). This makes arbitrary JVM control flow
//     encodable: each basic block becomes a case in a pc-dispatch loop.
//   - Object header word = class id. Fields follow the header.
//   - Arrays: [marker][length][typecode|elemClassId][elements...]
//   - Strings: object header + buffer pointer; buffer = [length][utf-8].
//     String operations are provided by host imports ("env.*") implemented
//     in the generated runtime.js (and lib/host.ts for in-browser runs).
//   - Virtual/interface dispatch uses call_indirect through a function
//     table, grouped by the runtime class id of the receiver.
//
// Anything outside the supported subset is reported by the coverage
// analysis (assessTranslation) instead of being silently faked.

import {
  parseMethodDescriptor, parseFieldDescriptor, isRef as _isRef,
  type MethodDescriptor, type JvmType,
} from "./descriptor";
import {
  cpRef, cpClassName, cpStringValue, cpNat, cpUtf8, u2At, i2At, i4At,
  ACC_STATIC,
  type ClassFile, type ClassMethod, type Instruction,
} from "./classfile";
import { emitFunction } from "./emit";

// ---------------------------------------------------------------------------
// Constants / layout ids

export const CLASS_IDS = {
  NULL: 0,
  OBJECT: 1,
  STRING: 2,
  STRING_BUILDER: 3,
  INTEGER: 4,
  LONG: 5,
  FLOAT_: 6,
  DOUBLE_: 7,
  PRINT_STREAM: 8,
  PRINT_STREAM_IN: 9,
  NUMBER: 10,
  BOOLEAN: 11,
  CHARACTER: 12,
  BYTE_: 13,
  SHORT_: 14,
  THROWABLE: 15,
  EXCEPTION: 16,
  RUNTIME_EXCEPTION: 17,
  ARITHMETIC_EXCEPTION: 18,
  NULL_POINTER_EXCEPTION: 19,
  ARRAY_INDEX_OUT_OF_BOUNDS_EXCEPTION: 20,
  INDEX_OUT_OF_BOUNDS_EXCEPTION: 21,
  CLASS_CAST_EXCEPTION: 22,
  NEGATIVE_ARRAY_SIZE_EXCEPTION: 23,
  ARRAY_STORE_EXCEPTION: 24,
  ARRAYLIST: 25,
  LINKEDLIST: 26,
  HASHMAP: 27,
  LINKEDHASHMAP: 28,
  HASHSET: 29,
  LINKEDHASHSET: 30,
  RANDOM: 31,
  STRING_TOKENIZER: 32,
  OPTIONAL: 33,
  ARRAYLIST_ITR: 34,
  ARRAYLIST_LISTITR: 35,
  SIMPLE_ENTRY: 36,
  HASHMAP_KEYITER: 37,
  HASHMAP_VALITER: 38,
  HASHMAP_ENTRYITER: 39,
  HASHMAP_KEYSET: 40,
  HASHMAP_VALUES: 41,
  HASHMAP_ENTRYSET: 42,
  LINKEDLIST_ITR: 43,
  ARRAYS_ARRAYLIST: 44,
  BAOS: 45,
  BAIS: 46,
  STRING_WRITER: 47,
  STRING_READER: 48,
  BUFFERED_READER: 49,
  PRINT_WRITER: 50,
  BIGINTEGER: 51,
  IOEXCEPTION: 52,
  NO_SUCH_ELEMENT_EXCEPTION: 53,
  ILLEGAL_STATE_EXCEPTION: 54,
  UNSUPPORTED_OP_EXCEPTION: 55,
  ILLEGAL_ARGUMENT_EXCEPTION: 56,
  FILE: 57,
  FILE_INPUT_STREAM: 58,
  FILE_OUTPUT_STREAM: 59,
  RANDOM_ACCESS_FILE: 60,
  URL: 61,
  POINT: 62,
  DIMENSION: 63,
  AWT_EXCEPTION: 64,
  FILE_NOT_FOUND_EXCEPTION: 65,
  SOCKET: 66,
  SOCKET_EXCEPTION: 67,
  CONNECT_EXCEPTION: 68,
  UNKNOWN_HOST_EXCEPTION: 69,
  PROTOCOL_EXCEPTION: 70,
  SOCKET_TIMEOUT_EXCEPTION: 71,
  INET_ADDRESS: 72,
  INET_SOCKET_ADDRESS: 73,
  URL_CONNECTION: 74,
  HTTP_URL_CONNECTION: 75,
  INPUT_STREAM: 76,
  OUTPUT_STREAM: 77,
  BUFFERED_IMAGE: 78,
  CANVAS: 79,
  GRAPHICS: 80,
  MOUSE_INFO: 81,
  POINTER_INFO: 82,
  ROBOT: 83,
  JOPTION_PANE: 84,
  UIMANAGER: 85,
  BORDER_LAYOUT: 86,
  JFILE_CHOOSER: 87,
  FILE_NAME_EXTENSION_FILTER: 88,
  SWING_UTILITIES: 89,
  COLOR: 90,
  OBJECT_OUTPUT_STREAM: 92,
  OBJECT_INPUT_STREAM: 93,
  INSETS: 94,
  RECTANGLE: 95,
  AFFINE_TRANSFORM: 96,
  ARRAY: -1,
} as const;

const PSEUDO_SUPER: Record<string, string[]> = {
  "java/lang/Object": [],
  "java/lang/String": ["java/lang/Object"],
  "java/lang/StringBuilder": ["java/lang/Object"],
  "java/lang/StringBuffer": ["java/lang/Object"],
  "java/lang/Integer": ["java/lang/Number", "java/lang/Object"],
  "java/lang/Long": ["java/lang/Number", "java/lang/Object"],
  "java/lang/Float": ["java/lang/Number", "java/lang/Object"],
  "java/lang/Double": ["java/lang/Number", "java/lang/Object"],
  "java/lang/Number": ["java/lang/Object"],
  "java/lang/Boolean": ["java/lang/Object"],
  "java/lang/Character": ["java/lang/Object"],
  "java/lang/Byte": ["java/lang/Number", "java/lang/Object"],
  "java/lang/Short": ["java/lang/Number", "java/lang/Object"],
  "java/io/PrintStream": ["java/lang/Object"],
  "java/lang/Throwable": ["java/lang/Object"],
  "java/lang/Exception": ["java/lang/Throwable", "java/lang/Object"],
  "java/lang/RuntimeException": ["java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/ArithmeticException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/NullPointerException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/ClassCastException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/NegativeArraySizeException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/ArrayStoreException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/IndexOutOfBoundsException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/ArrayIndexOutOfBoundsException": ["java/lang/IndexOutOfBoundsException", "java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/IllegalStateException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/lang/UnsupportedOperationException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/util/NoSuchElementException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/io/IOException": ["java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/util/AbstractCollection": ["java/lang/Object"],
  "java/util/AbstractList": ["java/util/AbstractCollection", "java/lang/Object"],
  "java/util/AbstractSequentialList": ["java/util/AbstractList", "java/lang/Object"],
  "java/util/AbstractSet": ["java/util/AbstractCollection", "java/lang/Object"],
  "java/util/AbstractMap": ["java/lang/Object"],
  "java/util/ArrayList": ["java/util/AbstractList", "java/lang/Object"],
  "java/util/LinkedList": ["java/util/AbstractSequentialList", "java/lang/Object"],
  "java/util/Arrays$ArrayList": ["java/util/AbstractList", "java/lang/Object"],
  "java/util/HashMap": ["java/util/AbstractMap", "java/lang/Object"],
  "java/util/LinkedHashMap": ["java/util/HashMap", "java/lang/Object"],
  "java/util/HashSet": ["java/util/AbstractSet", "java/lang/Object"],
  "java/util/LinkedHashSet": ["java/util/HashSet", "java/lang/Object"],
  "java/util/HashMap$KeySet": ["java/util/AbstractSet", "java/lang/Object"],
  "java/util/HashMap$Values": ["java/util/AbstractCollection", "java/lang/Object"],
  "java/util/HashMap$EntrySet": ["java/util/AbstractSet", "java/lang/Object"],
  "java/io/InputStream": ["java/lang/Object"],
  "java/io/OutputStream": ["java/lang/Object"],
  "java/io/Reader": ["java/lang/Object"],
  "java/io/Writer": ["java/lang/Object"],
  "java/io/ByteArrayInputStream": ["java/io/InputStream", "java/lang/Object"],
  "java/io/ByteArrayOutputStream": ["java/io/OutputStream", "java/lang/Object"],
  "java/io/StringReader": ["java/io/Reader", "java/lang/Object"],
  "java/io/StringWriter": ["java/io/Writer", "java/lang/Object"],
  "java/io/BufferedReader": ["java/io/Reader", "java/lang/Object"],
  "java/io/PrintWriter": ["java/io/Writer", "java/lang/Object"],
  "java/math/BigInteger": ["java/lang/Number", "java/lang/Object"],
  "java/lang/IllegalArgumentException": ["java/lang/RuntimeException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/io/File": ["java/lang/Object"],
  "java/io/FileInputStream": ["java/io/InputStream", "java/lang/Object"],
  "java/io/FileOutputStream": ["java/io/OutputStream", "java/lang/Object"],
  "java/io/RandomAccessFile": ["java/lang/Object"],
  "java/io/FileNotFoundException": ["java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/URL": ["java/lang/Object"],
  "java/awt/Point": ["java/awt/Point2D", "java/lang/Object"],
  "java/awt/Dimension": ["java/lang/Object"],
  "java/awt/AWTException": ["java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],  "java/net/Socket": ["java/lang/Object"],
  "java/net/SocketException": ["java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/ConnectException": ["java/net/SocketException", "java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/UnknownHostException": ["java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/ProtocolException": ["java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/SocketTimeoutException": ["java/io/InterruptedIOException", "java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/InetAddress": ["java/lang/Object"],
  "java/net/InetSocketAddress": ["java/net/SocketAddress", "java/lang/Object"],
  "java/net/URLConnection": ["java/lang/Object"],
  "java/net/HttpURLConnection": ["java/net/URLConnection", "java/lang/Object"],
  "java/awt/image/BufferedImage": ["java/awt/Image", "java/lang/Object"],
  "java/awt/Canvas": ["java/awt/Component", "java/awt/Container", "java/lang/Object"],
  "java/awt/Graphics": ["java/lang/Object"],
  "java/awt/MouseInfo": ["java/lang/Object"],
  "java/awt/PointerInfo": ["java/lang/Object"],
  "java/awt/Robot": ["java/lang/Object"],
  "javax/swing/JOptionPane": ["javax/swing/JComponent", "java/awt/Container", "java/lang/Object"],
  "javax/swing/UIManager": ["java/lang/Object"],
  "javax/swing/JFileChooser": ["javax/swing/JComponent", "java/awt/Container", "java/lang/Object"],
  "javax/swing/filechooser/FileNameExtensionFilter": ["javax/swing/filechooser/FileFilter", "java/lang/Object"],
  "javax/swing/SwingUtilities": ["java/lang/Object"],
  "java/awt/Color": ["java/lang/Object"],
  "java/awt/BorderLayout": ["java/lang/Object"],
  "java/io/ObjectOutputStream": ["java/io/OutputStream", "java/io/FilterOutputStream", "java/lang/Object"],
  "java/io/ObjectInputStream": ["java/io/InputStream", "java/lang/Object"],
  "java/awt/Insets": ["java/lang/Object"],
  "java/awt/Rectangle": ["java/awt/Rectangle2D", "java/lang/Object"],
  "java/awt/geom/AffineTransform": ["java/lang/Object"],
};

const PSEUDO_INTERFACES: Record<string, string[]> = {
  "java/lang/String": ["java/lang/CharSequence", "java/lang/Comparable", "java/io/Serializable"],
  "java/lang/Integer": ["java/lang/Comparable", "java/io/Serializable"],
  "java/lang/Long": ["java/lang/Comparable", "java/io/Serializable"],
  "java/lang/Float": ["java/lang/Comparable", "java/io/Serializable"],
  "java/lang/Double": ["java/lang/Comparable", "java/io/Serializable"],
  "java/lang/Boolean": ["java/lang/Comparable", "java/io/Serializable"],
  "java/lang/Character": ["java/lang/Comparable", "java/io/Serializable"],
  "java/lang/StringBuilder": ["java/lang/CharSequence", "java/lang/Comparable", "java/io/Serializable"],
  "java/util/ArrayList": ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
  "java/util/LinkedList": ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
  "java/util/Arrays$ArrayList": ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
  "java/util/HashMap": ["java/util/Map"],
  "java/util/LinkedHashMap": ["java/util/Map"],
  "java/util/HashSet": ["java/util/Set", "java/util/Collection"],
  "java/util/LinkedHashSet": ["java/util/Set", "java/util/Collection"],
  "java/util/HashMap$KeySet": ["java/util/Set", "java/util/Collection"],
  "java/util/HashMap$Values": ["java/util/Collection"],
  "java/util/HashMap$EntrySet": ["java/util/Set", "java/util/Collection"],
  "java/util/ArrayList$Itr": ["java/util/Iterator"],
  "java/util/ArrayList$ListItr": ["java/util/ListIterator", "java/util/Iterator"],
  "java/util/LinkedList$ListItr": ["java/util/ListIterator", "java/util/Iterator"],
  "java/util/HashMap$KeyIterator": ["java/util/Iterator"],
  "java/util/HashMap$ValueIterator": ["java/util/Iterator"],
  "java/util/HashMap$EntryIterator": ["java/util/Iterator"],
  "java/util/AbstractMap$SimpleEntry": ["java/util/Map$Entry"],
  "java/util/StringTokenizer": ["java/util/Enumeration"],
  "java/math/BigInteger": ["java/lang/Comparable"],
  "java/lang/StringBuffer": ["java/lang/CharSequence", "java/lang/Comparable", "java/io/Serializable"],
  "java/io/File": ["java/lang/Object"],
  "java/io/FileInputStream": ["java/io/InputStream", "java/lang/Object"],
  "java/io/FileOutputStream": ["java/io/OutputStream", "java/lang/Object"],
  "java/io/RandomAccessFile": ["java/lang/Object"],
  "java/io/FileNotFoundException": ["java/io/IOException", "java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],
  "java/net/URL": ["java/lang/Object"],
  "java/awt/Point": ["java/awt/Point2D", "java/lang/Object"],
  "java/awt/Dimension": ["java/lang/Object"],
  "java/awt/AWTException": ["java/lang/Exception", "java/lang/Throwable", "java/lang/Object"],  "java/net/Socket": [],
  "java/net/InetAddress": [],
  "java/net/InetSocketAddress": [],
  "java/net/URLConnection": [],
  "java/net/HttpURLConnection": [],
  "java/io/InputStream": [],
  "java/io/OutputStream": [],
};

const PSEUDO_SIZE: Record<string, number> = {
  "java/lang/Object": 16,
  "java/lang/String": 16,
  "java/lang/StringBuilder": 32,
  "java/lang/StringBuffer": 32,
  "java/lang/Integer": 16,
  "java/lang/Long": 16,
  "java/lang/Float": 16,
  "java/lang/Double": 16,
  "java/lang/Boolean": 16,
  "java/lang/Character": 16,
  "java/lang/Byte": 16,
  "java/lang/Short": 16,
  "java/lang/Number": 16,
  "java/io/PrintStream": 32,
  "java/lang/Throwable": 32,
  "java/lang/Exception": 32,
  "java/lang/RuntimeException": 32,
  "java/lang/ArithmeticException": 32,
  "java/lang/NullPointerException": 32,
  "java/lang/ArrayIndexOutOfBoundsException": 32,
  "java/lang/IndexOutOfBoundsException": 32,
  "java/lang/ClassCastException": 32,
  "java/lang/NegativeArraySizeException": 32,
  "java/lang/ArrayStoreException": 32,
  "java/lang/IllegalStateException": 32,
  "java/lang/UnsupportedOperationException": 32,
  "java/util/NoSuchElementException": 32,
  "java/io/IOException": 32,
  "java/util/ArrayList": 16,
  "java/util/LinkedList": 16,
  "java/util/Arrays$ArrayList": 16,
  "java/util/HashMap": 16,
  "java/util/LinkedHashMap": 16,
  "java/util/HashSet": 16,
  "java/util/LinkedHashSet": 16,
  "java/util/HashMap$KeySet": 16,
  "java/util/HashMap$Values": 16,
  "java/util/HashMap$EntrySet": 16,
  "java/util/ArrayList$Itr": 16,
  "java/util/ArrayList$ListItr": 16,
  "java/util/LinkedList$ListItr": 16,
  "java/util/HashMap$KeyIterator": 16,
  "java/util/HashMap$ValueIterator": 16,
  "java/util/HashMap$EntryIterator": 16,
  "java/util/AbstractMap$SimpleEntry": 16,
  "java/util/Random": 16,
  "java/util/StringTokenizer": 16,
  "java/util/Optional": 16,
  "java/io/ByteArrayOutputStream": 16,
  "java/io/ByteArrayInputStream": 16,
  "java/io/StringWriter": 16,
  "java/io/StringReader": 16,
  "java/io/BufferedReader": 16,
  "java/io/PrintWriter": 16,
  "java/math/BigInteger": 16,
  "java/lang/IllegalArgumentException": 32,
  "java/io/File": 16,
  "java/io/FileInputStream": 16,
  "java/io/FileOutputStream": 16,
  "java/io/RandomAccessFile": 16,
  "java/io/FileNotFoundException": 32,
  "java/net/URL": 16,
  "java/awt/Point": 16,
  "java/awt/Dimension": 16,
  "java/awt/AWTException": 32,  "java/io/InputStream": 16,
  "java/io/OutputStream": 16,
  "java/net/Socket": 16,
  "java/net/SocketException": 16,
  "java/net/ConnectException": 16,
  "java/net/UnknownHostException": 16,
  "java/net/ProtocolException": 16,
  "java/net/SocketTimeoutException": 16,
  "java/net/InetAddress": 16,
  "java/net/InetSocketAddress": 16,
  "java/net/URLConnection": 16,
  "java/net/HttpURLConnection": 16,
  "java/awt/image/BufferedImage": 16,
  "java/awt/Canvas": 16,
  "java/awt/Graphics": 16,
  "java/awt/MouseInfo": 16,
  "java/awt/PointerInfo": 16,
  "java/awt/Robot": 16,
  "javax/swing/JOptionPane": 16,
  "javax/swing/UIManager": 16,
  "javax/swing/JFileChooser": 16,
  "javax/swing/filechooser/FileNameExtensionFilter": 16,
  "javax/swing/SwingUtilities": 16,
  "java/awt/Color": 16,
  "java/awt/BorderLayout": 16,
  "java/io/ObjectOutputStream": 16,
  "java/io/ObjectInputStream": 16,
  "java/awt/Insets": 32,
  "java/awt/Rectangle": 32,
  "java/awt/geom/AffineTransform": 56,
};

const PSEUDO_CLASS_OF: Record<string, number> = {
  "java/lang/Object": CLASS_IDS.OBJECT,
  "java/lang/String": CLASS_IDS.STRING,
  "java/lang/StringBuilder": CLASS_IDS.STRING_BUILDER,
  "java/lang/StringBuffer": CLASS_IDS.STRING_BUILDER,
  "java/lang/Integer": CLASS_IDS.INTEGER,
  "java/lang/Long": CLASS_IDS.LONG,
  "java/lang/Float": CLASS_IDS.FLOAT_,
  "java/lang/Double": CLASS_IDS.DOUBLE_,
  "java/lang/Boolean": CLASS_IDS.BOOLEAN,
  "java/lang/Character": CLASS_IDS.CHARACTER,
  "java/lang/Byte": CLASS_IDS.BYTE_,
  "java/lang/Short": CLASS_IDS.SHORT_,
  "java/lang/Number": CLASS_IDS.NUMBER,
  "java/io/PrintStream": CLASS_IDS.PRINT_STREAM,
  "java/lang/Throwable": CLASS_IDS.THROWABLE,
  "java/lang/Exception": CLASS_IDS.EXCEPTION,
  "java/lang/RuntimeException": CLASS_IDS.RUNTIME_EXCEPTION,
  "java/lang/ArithmeticException": CLASS_IDS.ARITHMETIC_EXCEPTION,
  "java/lang/NullPointerException": CLASS_IDS.NULL_POINTER_EXCEPTION,
  "java/lang/ArrayIndexOutOfBoundsException": CLASS_IDS.ARRAY_INDEX_OUT_OF_BOUNDS_EXCEPTION,
  "java/lang/IndexOutOfBoundsException": CLASS_IDS.INDEX_OUT_OF_BOUNDS_EXCEPTION,
  "java/lang/ClassCastException": CLASS_IDS.CLASS_CAST_EXCEPTION,
  "java/lang/NegativeArraySizeException": CLASS_IDS.NEGATIVE_ARRAY_SIZE_EXCEPTION,
  "java/lang/ArrayStoreException": CLASS_IDS.ARRAY_STORE_EXCEPTION,
  "java/util/ArrayList": CLASS_IDS.ARRAYLIST,
  "java/util/LinkedList": CLASS_IDS.LINKEDLIST,
  "java/util/HashMap": CLASS_IDS.HASHMAP,
  "java/util/LinkedHashMap": CLASS_IDS.LINKEDHASHMAP,
  "java/util/HashSet": CLASS_IDS.HASHSET,
  "java/util/LinkedHashSet": CLASS_IDS.LINKEDHASHSET,
  "java/util/Random": CLASS_IDS.RANDOM,
  "java/util/StringTokenizer": CLASS_IDS.STRING_TOKENIZER,
  "java/util/Optional": CLASS_IDS.OPTIONAL,
  "java/util/ArrayList$Itr": CLASS_IDS.ARRAYLIST_ITR,
  "java/util/ArrayList$ListItr": CLASS_IDS.ARRAYLIST_LISTITR,
  "java/util/AbstractMap$SimpleEntry": CLASS_IDS.SIMPLE_ENTRY,
  "java/util/HashMap$KeyIterator": CLASS_IDS.HASHMAP_KEYITER,
  "java/util/HashMap$ValueIterator": CLASS_IDS.HASHMAP_VALITER,
  "java/util/HashMap$EntryIterator": CLASS_IDS.HASHMAP_ENTRYITER,
  "java/util/HashMap$KeySet": CLASS_IDS.HASHMAP_KEYSET,
  "java/util/HashMap$Values": CLASS_IDS.HASHMAP_VALUES,
  "java/util/HashMap$EntrySet": CLASS_IDS.HASHMAP_ENTRYSET,
  "java/util/LinkedList$ListItr": CLASS_IDS.LINKEDLIST_ITR,
  "java/util/Arrays$ArrayList": CLASS_IDS.ARRAYS_ARRAYLIST,
  "java/io/ByteArrayOutputStream": CLASS_IDS.BAOS,
  "java/io/ByteArrayInputStream": CLASS_IDS.BAIS,
  "java/io/StringWriter": CLASS_IDS.STRING_WRITER,
  "java/io/StringReader": CLASS_IDS.STRING_READER,
  "java/io/BufferedReader": CLASS_IDS.BUFFERED_READER,
  "java/io/PrintWriter": CLASS_IDS.PRINT_WRITER,
  "java/math/BigInteger": CLASS_IDS.BIGINTEGER,
  "java/io/IOException": CLASS_IDS.IOEXCEPTION,
  "java/util/NoSuchElementException": CLASS_IDS.NO_SUCH_ELEMENT_EXCEPTION,
  "java/lang/IllegalStateException": CLASS_IDS.ILLEGAL_STATE_EXCEPTION,
  "java/lang/UnsupportedOperationException": CLASS_IDS.UNSUPPORTED_OP_EXCEPTION,
  "java/lang/IllegalArgumentException": CLASS_IDS.ILLEGAL_ARGUMENT_EXCEPTION,
  "java/io/File": CLASS_IDS.FILE,
  "java/io/FileInputStream": CLASS_IDS.FILE_INPUT_STREAM,
  "java/io/FileOutputStream": CLASS_IDS.FILE_OUTPUT_STREAM,
  "java/io/RandomAccessFile": CLASS_IDS.RANDOM_ACCESS_FILE,
  "java/io/FileNotFoundException": CLASS_IDS.FILE_NOT_FOUND_EXCEPTION,
  "java/net/URL": CLASS_IDS.URL,
  "java/awt/Point": CLASS_IDS.POINT,
  "java/awt/Dimension": CLASS_IDS.DIMENSION,
  "java/awt/AWTException": CLASS_IDS.AWT_EXCEPTION,
  "java/io/InputStream": CLASS_IDS.INPUT_STREAM,
  "java/io/OutputStream": CLASS_IDS.OUTPUT_STREAM,
  "java/net/Socket": CLASS_IDS.SOCKET,
  "java/net/SocketException": CLASS_IDS.SOCKET_EXCEPTION,
  "java/net/ConnectException": CLASS_IDS.CONNECT_EXCEPTION,
  "java/net/UnknownHostException": CLASS_IDS.UNKNOWN_HOST_EXCEPTION,
  "java/net/ProtocolException": CLASS_IDS.PROTOCOL_EXCEPTION,
  "java/net/SocketTimeoutException": CLASS_IDS.SOCKET_TIMEOUT_EXCEPTION,
  "java/net/InetAddress": CLASS_IDS.INET_ADDRESS,
  "java/net/InetSocketAddress": CLASS_IDS.INET_SOCKET_ADDRESS,
  "java/net/URLConnection": CLASS_IDS.URL_CONNECTION,
  "java/net/HttpURLConnection": CLASS_IDS.HTTP_URL_CONNECTION,
  "java/awt/image/BufferedImage": CLASS_IDS.BUFFERED_IMAGE,
  "java/awt/Canvas": CLASS_IDS.CANVAS,
  "java/awt/Graphics": CLASS_IDS.GRAPHICS,
  "java/awt/MouseInfo": CLASS_IDS.MOUSE_INFO,
  "java/awt/PointerInfo": CLASS_IDS.POINTER_INFO,
  "java/awt/Robot": CLASS_IDS.ROBOT,
  "javax/swing/JOptionPane": CLASS_IDS.JOPTION_PANE,
  "javax/swing/UIManager": CLASS_IDS.UIMANAGER,
  "javax/swing/JFileChooser": CLASS_IDS.JFILE_CHOOSER,
  "javax/swing/filechooser/FileNameExtensionFilter": CLASS_IDS.FILE_NAME_EXTENSION_FILTER,
  "javax/swing/SwingUtilities": CLASS_IDS.SWING_UTILITIES,
  "java/awt/Color": CLASS_IDS.COLOR,
  "java/awt/BorderLayout": CLASS_IDS.BORDER_LAYOUT,
  "java/io/ObjectOutputStream": CLASS_IDS.OBJECT_OUTPUT_STREAM,
  "java/io/ObjectInputStream": CLASS_IDS.OBJECT_INPUT_STREAM,
  "java/awt/Insets": CLASS_IDS.INSETS,
  "java/awt/Rectangle": CLASS_IDS.RECTANGLE,
  "java/awt/geom/AffineTransform": CLASS_IDS.AFFINE_TRANSFORM,
};


export const PSEUDO_ID_MAP: Record<string, number> = {
  "java/lang/Object": CLASS_IDS.OBJECT,
  "java/lang/String": CLASS_IDS.STRING,
  "java/lang/StringBuilder": CLASS_IDS.STRING_BUILDER,
  "java/lang/StringBuffer": CLASS_IDS.STRING_BUILDER,
  "java/lang/Integer": CLASS_IDS.INTEGER,
  "java/lang/Long": CLASS_IDS.LONG,
  "java/lang/Float": CLASS_IDS.FLOAT_,
  "java/lang/Double": CLASS_IDS.DOUBLE_,
  "java/lang/Boolean": CLASS_IDS.BOOLEAN,
  "java/lang/Character": CLASS_IDS.CHARACTER,
  "java/lang/Byte": CLASS_IDS.BYTE_,
  "java/lang/Short": CLASS_IDS.SHORT_,
  "java/lang/Number": CLASS_IDS.NUMBER,
  "java/io/PrintStream": CLASS_IDS.PRINT_STREAM,
  "java/lang/Throwable": CLASS_IDS.THROWABLE,
  "java/lang/Exception": CLASS_IDS.EXCEPTION,
  "java/lang/RuntimeException": CLASS_IDS.RUNTIME_EXCEPTION,
  "java/lang/ArithmeticException": CLASS_IDS.ARITHMETIC_EXCEPTION,
  "java/lang/NullPointerException": CLASS_IDS.NULL_POINTER_EXCEPTION,
  "java/lang/ArrayIndexOutOfBoundsException": CLASS_IDS.ARRAY_INDEX_OUT_OF_BOUNDS_EXCEPTION,
  "java/lang/IndexOutOfBoundsException": CLASS_IDS.INDEX_OUT_OF_BOUNDS_EXCEPTION,
  "java/lang/ClassCastException": CLASS_IDS.CLASS_CAST_EXCEPTION,
  "java/lang/NegativeArraySizeException": CLASS_IDS.NEGATIVE_ARRAY_SIZE_EXCEPTION,
  "java/lang/ArrayStoreException": CLASS_IDS.ARRAY_STORE_EXCEPTION,
  "java/util/ArrayList": CLASS_IDS.ARRAYLIST,
  "java/util/LinkedList": CLASS_IDS.LINKEDLIST,
  "java/util/HashMap": CLASS_IDS.HASHMAP,
  "java/util/LinkedHashMap": CLASS_IDS.LINKEDHASHMAP,
  "java/util/HashSet": CLASS_IDS.HASHSET,
  "java/util/LinkedHashSet": CLASS_IDS.LINKEDHASHSET,
  "java/util/Random": CLASS_IDS.RANDOM,
  "java/util/StringTokenizer": CLASS_IDS.STRING_TOKENIZER,
  "java/util/Optional": CLASS_IDS.OPTIONAL,
  "java/util/ArrayList$Itr": CLASS_IDS.ARRAYLIST_ITR,
  "java/util/ArrayList$ListItr": CLASS_IDS.ARRAYLIST_LISTITR,
  "java/util/AbstractMap$SimpleEntry": CLASS_IDS.SIMPLE_ENTRY,
  "java/util/HashMap$KeyIterator": CLASS_IDS.HASHMAP_KEYITER,
  "java/util/HashMap$ValueIterator": CLASS_IDS.HASHMAP_VALITER,
  "java/util/HashMap$EntryIterator": CLASS_IDS.HASHMAP_ENTRYITER,
  "java/util/HashMap$KeySet": CLASS_IDS.HASHMAP_KEYSET,
  "java/util/HashMap$Values": CLASS_IDS.HASHMAP_VALUES,
  "java/util/HashMap$EntrySet": CLASS_IDS.HASHMAP_ENTRYSET,
  "java/util/LinkedList$ListItr": CLASS_IDS.LINKEDLIST_ITR,
  "java/util/Arrays$ArrayList": CLASS_IDS.ARRAYS_ARRAYLIST,
  "java/io/ByteArrayOutputStream": CLASS_IDS.BAOS,
  "java/io/ByteArrayInputStream": CLASS_IDS.BAIS,
  "java/io/StringWriter": CLASS_IDS.STRING_WRITER,
  "java/io/StringReader": CLASS_IDS.STRING_READER,
  "java/io/BufferedReader": CLASS_IDS.BUFFERED_READER,
  "java/io/PrintWriter": CLASS_IDS.PRINT_WRITER,
  "java/math/BigInteger": CLASS_IDS.BIGINTEGER,
  "java/io/IOException": CLASS_IDS.IOEXCEPTION,
  "java/util/NoSuchElementException": CLASS_IDS.NO_SUCH_ELEMENT_EXCEPTION,
  "java/lang/IllegalStateException": CLASS_IDS.ILLEGAL_STATE_EXCEPTION,
  "java/lang/UnsupportedOperationException": CLASS_IDS.UNSUPPORTED_OP_EXCEPTION,
  "java/lang/IllegalArgumentException": CLASS_IDS.ILLEGAL_ARGUMENT_EXCEPTION,
  "java/io/File": CLASS_IDS.FILE,
  "java/io/FileInputStream": CLASS_IDS.FILE_INPUT_STREAM,
  "java/io/FileOutputStream": CLASS_IDS.FILE_OUTPUT_STREAM,
  "java/io/RandomAccessFile": CLASS_IDS.RANDOM_ACCESS_FILE,
  "java/io/FileNotFoundException": CLASS_IDS.FILE_NOT_FOUND_EXCEPTION,
  "java/net/URL": CLASS_IDS.URL,
  "java/awt/Point": CLASS_IDS.POINT,
  "java/awt/Dimension": CLASS_IDS.DIMENSION,
  "java/awt/AWTException": CLASS_IDS.AWT_EXCEPTION,
  "java/io/InputStream": CLASS_IDS.INPUT_STREAM,
  "java/io/OutputStream": CLASS_IDS.OUTPUT_STREAM,
  "java/net/Socket": CLASS_IDS.SOCKET,
  "java/net/SocketException": CLASS_IDS.SOCKET_EXCEPTION,
  "java/net/ConnectException": CLASS_IDS.CONNECT_EXCEPTION,
  "java/net/UnknownHostException": CLASS_IDS.UNKNOWN_HOST_EXCEPTION,
  "java/net/ProtocolException": CLASS_IDS.PROTOCOL_EXCEPTION,
  "java/net/SocketTimeoutException": CLASS_IDS.SOCKET_TIMEOUT_EXCEPTION,
  "java/net/InetAddress": CLASS_IDS.INET_ADDRESS,
  "java/net/InetSocketAddress": CLASS_IDS.INET_SOCKET_ADDRESS,
  "java/net/URLConnection": CLASS_IDS.URL_CONNECTION,
  "java/net/HttpURLConnection": CLASS_IDS.HTTP_URL_CONNECTION,
  "java/awt/image/BufferedImage": CLASS_IDS.BUFFERED_IMAGE,
  "java/awt/Canvas": CLASS_IDS.CANVAS,
  "java/awt/Graphics": CLASS_IDS.GRAPHICS,
  "java/awt/MouseInfo": CLASS_IDS.MOUSE_INFO,
  "java/awt/PointerInfo": CLASS_IDS.POINTER_INFO,
  "java/awt/Robot": CLASS_IDS.ROBOT,
  "javax/swing/JOptionPane": CLASS_IDS.JOPTION_PANE,
  "javax/swing/UIManager": CLASS_IDS.UIMANAGER,
  "javax/swing/JFileChooser": CLASS_IDS.JFILE_CHOOSER,
  "javax/swing/filechooser/FileNameExtensionFilter": CLASS_IDS.FILE_NAME_EXTENSION_FILTER,
  "javax/swing/SwingUtilities": CLASS_IDS.SWING_UTILITIES,
  "java/awt/Color": CLASS_IDS.COLOR,
  "java/awt/BorderLayout": CLASS_IDS.BORDER_LAYOUT,
  "java/io/ObjectOutputStream": CLASS_IDS.OBJECT_OUTPUT_STREAM,
  "java/io/ObjectInputStream": CLASS_IDS.OBJECT_INPUT_STREAM,
  "java/awt/Insets": CLASS_IDS.INSETS,
  "java/awt/Rectangle": CLASS_IDS.RECTANGLE,
  "java/awt/geom/AffineTransform": CLASS_IDS.AFFINE_TRANSFORM,
};

export const OUT_PTR = 8;
export const ERR_PTR = 16;
export const IN_PTR = 24;
export const STRINGS_BASE = 1024;
export const SP_CELL = 0;
export const HEAP_CELL = 4;
/** Pending-exception object pointer (0 = none). Set by trap sites / athrow /
 * caught by the per-block landing pad; read by callers after wasm calls. */
export const EXC_CELL = 32;
/** Built-in exception classes materialized as singletons in the static image
 * so runtime traps (NPE, /0, bounds, ...) can raise them without allocating. */
/** Integer constants on pseudo classes (HttpURLConnection.HTTP_OK etc.),
 *  materialized as immediate values at getstatic sites. */
export const PSEUDO_INT_STATICS: Record<string, number> = {
  "java/net/HttpURLConnection.HTTP_CONTINUE": 100,
  "java/net/HttpURLConnection.HTTP_SWITCHING_PROTOCOLS": 101,
  "java/net/HttpURLConnection.HTTP_OK": 200,
  "java/net/HttpURLConnection.HTTP_CREATED": 201,
  "java/net/HttpURLConnection.HTTP_ACCEPTED": 202,
  "java/net/HttpURLConnection.HTTP_NON_AUTHORITATIVE": 203,
  "java/net/HttpURLConnection.HTTP_NO_CONTENT": 204,
  "java/net/HttpURLConnection.HTTP_RESET": 205,
  "java/net/HttpURLConnection.HTTP_PARTIAL": 206,
  "java/net/HttpURLConnection.HTTP_MULTI_STATUS": 207,
  "java/net/HttpURLConnection.HTTP_MULT_CHOICE": 300,
  "java/net/HttpURLConnection.HTTP_MOVED_PERM": 301,
  "java/net/HttpURLConnection.HTTP_MOVED_TEMP": 302,
  "java/net/HttpURLConnection.HTTP_SEE_OTHER": 303,
  "java/net/HttpURLConnection.HTTP_NOT_MODIFIED": 304,
  "java/net/HttpURLConnection.HTTP_USE_PROXY": 305,
  "java/net/HttpURLConnection.HTTP_TEMP_REDIRECT": 307,
  "java/net/HttpURLConnection.HTTP_BAD_REQUEST": 400,
  "java/net/HttpURLConnection.HTTP_UNAUTHORIZED": 401,
  "java/net/HttpURLConnection.HTTP_PAYMENT_REQUIRED": 402,
  "java/net/HttpURLConnection.HTTP_FORBIDDEN": 403,
  "java/net/HttpURLConnection.HTTP_NOT_FOUND": 404,
  "java/net/HttpURLConnection.HTTP_METHOD_NOT_ALLOWED": 405,
  "java/net/HttpURLConnection.HTTP_NOT_ACCEPTABLE": 406,
  "java/net/HttpURLConnection.HTTP_PROXY_AUTHENTICATION_REQUIRED": 407,
  "java/net/HttpURLConnection.HTTP_REQUEST_TIMEOUT": 408,
  "java/net/HttpURLConnection.HTTP_CONFLICT": 409,
  "java/net/HttpURLConnection.HTTP_GONE": 410,
  "java/net/HttpURLConnection.HTTP_LENGTH_REQUIRED": 411,
  "java/net/HttpURLConnection.HTTP_PRECONDITION_FAILED": 412,
  "java/net/HttpURLConnection.HTTP_ENTITY_TOO_LARGE": 413,
  "java/net/HttpURLConnection.HTTP_REQ_TOO_LONG": 414,
  "java/net/HttpURLConnection.HTTP_UNSUPPORTED_TYPE": 415,
  "java/net/HttpURLConnection.HTTP_INTERNAL_ERROR": 500,
  "java/net/HttpURLConnection.HTTP_NOT_IMPLEMENTED": 501,
  "java/net/HttpURLConnection.HTTP_BAD_GATEWAY": 502,
  "java/net/HttpURLConnection.HTTP_UNAVAILABLE": 503,
  "java/net/HttpURLConnection.HTTP_GATEWAY_TIMEOUT": 504,
  "java/net/HttpURLConnection.HTTP_VERSION": 505,
  "java/awt/image/BufferedImage.TYPE_CUSTOM": 0,
  "java/awt/image/BufferedImage.TYPE_INT_RGB": 1,
  "java/awt/image/BufferedImage.TYPE_INT_ARGB": 2,
  "java/awt/image/BufferedImage.TYPE_INT_ARGB_PRE": 3,
  "java/awt/image/BufferedImage.TYPE_INT_BGR": 4,
  "java/awt/image/BufferedImage.TYPE_3BYTE_BGR": 5,
  "java/awt/image/BufferedImage.TYPE_4BYTE_ABGR": 6,
  "java/awt/image/BufferedImage.TYPE_4BYTE_ABGR_PRE": 7,
  "java/awt/image/BufferedImage.TYPE_USHORT_565_RGB": 8,
  "java/awt/image/BufferedImage.TYPE_USHORT_555_RGB": 9,
  "java/awt/image/BufferedImage.TYPE_BYTE_GRAY": 10,
  "java/awt/image/BufferedImage.TYPE_USHORT_GRAY": 11,
  "java/awt/image/BufferedImage.TYPE_BYTE_BINARY": 12,
  "javax/swing/JOptionPane.DEFAULT_OPTION": -1,
  "javax/swing/JOptionPane.YES_NO_OPTION": 0,
  "javax/swing/JOptionPane.YES_NO_CANCEL_OPTION": 1,
  "javax/swing/JOptionPane.OK_CANCEL_OPTION": 2,
  "javax/swing/JOptionPane.OK_OPTION": 0,
  "javax/swing/JOptionPane.CANCEL_OPTION": 2,
  "javax/swing/JOptionPane.YES_OPTION": 0,
  "javax/swing/JOptionPane.NO_OPTION": 1,
  "javax/swing/JOptionPane.CLOSED_OPTION": -1,
  "javax/swing/JOptionPane.ERROR_MESSAGE": 0,
  "javax/swing/JOptionPane.INFORMATION_MESSAGE": 1,
  "javax/swing/JOptionPane.WARNING_MESSAGE": 2,
  "javax/swing/JOptionPane.QUESTION_MESSAGE": 3,
  "javax/swing/JOptionPane.PLAIN_MESSAGE": -1,
  "javax/swing/JOptionPane.DEFAULT_ICON": -1,
  "javax/swing/JOptionPane.INFORMATION_DIALOG": 1,
  "javax/swing/JFileChooser.CANCEL_OPTION": 1,
  "javax/swing/JFileChooser.APPROVE_OPTION": 0,
  "javax/swing/JFileChooser.ERROR_OPTION": -1,
  "javax/swing/JFileChooser.FILES_ONLY": 0,
  "javax/swing/JFileChooser.DIRECTORIES_ONLY": 1,
  "javax/swing/JFileChooser.FILES_AND_DIRECTORIES": 2,
  "javax/swing/JFileChooser.CUSTOM_DIALOG": 2,
  "javax/swing/JFileChooser.OPEN_DIALOG": 0,
  "javax/swing/JFileChooser.SAVE_DIALOG": 1,
  "javax/swing/JFileChooser.READ_ONLY_DIALOG": 2,
};

/** String constants on pseudo classes (BorderLayout.NORTH etc.), materialized
 *  as interned String objects in the pseudo-static area. */
export const PSEUDO_STRING_STATICS: Record<string, string> = {
  "java/awt/BorderLayout.NORTH": "North",
  "java/awt/BorderLayout.SOUTH": "South",
  "java/awt/BorderLayout.EAST": "East",
  "java/awt/BorderLayout.WEST": "West",
  "java/awt/BorderLayout.CENTER": "Center",
  "java/awt/BorderLayout.PAGE_START": "PageStart",
  "java/awt/BorderLayout.PAGE_END": "PageEnd",
  "java/awt/BorderLayout.LINE_START": "LineStart",
  "java/awt/BorderLayout.LINE_END": "LineEnd",
};

/** Package-private helper types that appear in AWT/Swing descriptors flowing
 *  through pseudo-class dispatch groups (Graphics2D extends Graphics in real
 *  bytecode, file-chooser types, raster/color-model handles). Allocated by
 *  the host with a generic Object shell; only their existence matters. */
export const PSEUDO_AUX_CLASSES: Record<string, number> = {
  "java/awt/Graphics2D": CLASS_IDS.GRAPHICS,
  "java/awt/GraphicsConfiguration": CLASS_IDS.GRAPHICS,
  "java/awt/Font": CLASS_IDS.OBJECT,
  "java/awt/FontMetrics": CLASS_IDS.OBJECT,
  "java/awt/Stroke": CLASS_IDS.OBJECT,
  "java/awt/RenderingHints$Key": CLASS_IDS.OBJECT,
  "java/awt/image/WritableRaster": CLASS_IDS.OBJECT,
  "java/awt/image/Raster": CLASS_IDS.OBJECT,
  "java/awt/image/ColorModel": CLASS_IDS.OBJECT,
  "java/awt/image/ImageObserver": CLASS_IDS.OBJECT,
  "javax/swing/filechooser/FileFilter": CLASS_IDS.OBJECT,
  "javax/swing/filechooser/FileSystemView": CLASS_IDS.OBJECT,
  "javax/swing/LookAndFeel": CLASS_IDS.OBJECT,
  "javax/swing/plaf/UIResource": CLASS_IDS.OBJECT,
  "java/awt/Component$Orientation": CLASS_IDS.OBJECT,
  "java/awt/MenuContainer": CLASS_IDS.OBJECT,
  "java/awt/image/RenderedImage": CLASS_IDS.OBJECT,
};

export const BUILTIN_EXCEPTIONS = [
  "java/lang/ArithmeticException",
  "java/lang/NullPointerException",
  "java/lang/ArrayIndexOutOfBoundsException",
  "java/lang/IndexOutOfBoundsException",
  "java/lang/ClassCastException",
  "java/lang/NegativeArraySizeException",
  "java/lang/ArrayStoreException",
] as const;

// ---------------------------------------------------------------------------
// Host imports (fixed table; only used ones are emitted into the module, but
// indices are assigned from this fixed list for determinism of dispatch
// tables built from import indices).

export interface HostImportSpec { name: string; params: string[]; results: string[] }

export const HOST_IMPORTS: HostImportSpec[] = [
  { name: "printlnString", params: ["i32"], results: [] },
  { name: "printString", params: ["i32"], results: [] },
  { name: "printlnInt", params: ["i32"], results: [] },
  { name: "printInt", params: ["i32"], results: [] },
  { name: "printlnLong", params: ["i64"], results: [] },
  { name: "printLong", params: ["i64"], results: [] },
  { name: "printlnDouble", params: ["f64"], results: [] },
  { name: "printDouble", params: ["f64"], results: [] },
  { name: "printlnFloat", params: ["f32"], results: [] },
  { name: "printFloat", params: ["f32"], results: [] },
  { name: "printlnBool", params: ["i32"], results: [] },
  { name: "printBool", params: ["i32"], results: [] },
  { name: "printlnChar", params: ["i32"], results: [] },
  { name: "printChar", params: ["i32"], results: [] },
  { name: "println0", params: [], results: [] },
  { name: "eprintlnString", params: ["i32"], results: [] },
  { name: "eprintString", params: ["i32"], results: [] },
  { name: "eprintlnInt", params: ["i32"], results: [] },
  { name: "eprintlnLong", params: ["i64"], results: [] },
  { name: "eprintlnDouble", params: ["f64"], results: [] },
  { name: "eprintln0", params: [], results: [] },
  { name: "strConcat", params: ["i32", "i32"], results: ["i32"] },
  { name: "strEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "strCharAt", params: ["i32", "i32"], results: ["i32"] },
  { name: "strContains", params: ["i32", "i32"], results: ["i32"] },
  { name: "strStartsWith", params: ["i32", "i32"], results: ["i32"] },
  { name: "strEndsWith", params: ["i32", "i32"], results: ["i32"] },
  { name: "strCompareTo", params: ["i32", "i32"], results: ["i32"] },
  { name: "strIndexOf", params: ["i32", "i32"], results: ["i32"] },
  { name: "strIndexOfFrom", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strSubstring", params: ["i32", "i32"], results: ["i32"] },
  { name: "strSubstring2", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strTrim", params: ["i32"], results: ["i32"] },
  { name: "strUpper", params: ["i32"], results: ["i32"] },
  { name: "strLower", params: ["i32"], results: ["i32"] },
  { name: "strHashCode", params: ["i32"], results: ["i32"] },
  { name: "intToString", params: ["i32"], results: ["i32"] },
  { name: "longToString", params: ["i64"], results: ["i32"] },
  { name: "doubleToString", params: ["f64"], results: ["i32"] },
  { name: "floatToString", params: ["f32"], results: ["i32"] },
  { name: "boolToString", params: ["i32"], results: ["i32"] },
  { name: "charToString", params: ["i32"], results: ["i32"] },
  { name: "parseInt", params: ["i32"], results: ["i32"] },
  { name: "parseLong", params: ["i32"], results: ["i64"] },
  { name: "parseDouble", params: ["i32"], results: ["f64"] },
  { name: "boxInt", params: ["i32"], results: ["i32"] },
  { name: "boxLong", params: ["i64"], results: ["i32"] },
  { name: "boxFloat", params: ["f32"], results: ["i32"] },
  { name: "boxDouble", params: ["f64"], results: ["i32"] },
  { name: "boxBool", params: ["i32"], results: ["i32"] },
  { name: "boxChar", params: ["i32"], results: ["i32"] },
  { name: "initBoxInt", params: ["i32", "i32"], results: [] },
  { name: "initBoxLong", params: ["i32", "i64"], results: [] },
  { name: "initBoxFloat", params: ["i32", "f32"], results: [] },
  { name: "initBoxDouble", params: ["i32", "f64"], results: [] },
  { name: "strInit", params: ["i32", "i32"], results: [] },
  { name: "objToString", params: ["i32"], results: ["i32"] },
  { name: "sbNew", params: [], results: ["i32"] },
  { name: "sbInitStr", params: ["i32", "i32"], results: [] },
  { name: "sbAppendStr", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbAppendInt", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbAppendLong", params: ["i32", "i64"], results: ["i32"] },
  { name: "sbAppendChar", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbAppendBool", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbAppendDouble", params: ["i32", "f64"], results: ["i32"] },
  { name: "sbAppendFloat", params: ["i32", "f32"], results: ["i32"] },
  { name: "sbToString", params: ["i32"], results: ["i32"] },
  { name: "sbCharAt", params: ["i32", "i32"], results: ["i32"] },
  { name: "emptyStringArray", params: [], results: ["i32"] },
  { name: "mathMaxF", params: ["f32", "f32"], results: ["f32"] },
  { name: "mathMinF", params: ["f32", "f32"], results: ["f32"] },
  { name: "mathMaxD", params: ["f64", "f64"], results: ["f64"] },
  { name: "mathMinD", params: ["f64", "f64"], results: ["f64"] },
  { name: "mathPow", params: ["f64", "f64"], results: ["f64"] },
  { name: "strIndexOfChar", params: ["i32", "i32"], results: ["i32"] },
  // --- TeaVM-inspired classlib expansion (append-only; indices stable) ---
  { name: "strLastIndexOf", params: ["i32", "i32"], results: ["i32"] },
  { name: "strLastIndexOfFrom", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strLastIndexOfChar", params: ["i32", "i32"], results: ["i32"] },
  { name: "strLastIndexOfCharFrom", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strIndexOfCharFrom", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strEqualsIgnoreCase", params: ["i32", "i32"], results: ["i32"] },
  { name: "strReplaceChar", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strReplaceSeq", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "strRepeat", params: ["i32", "i32"], results: ["i32"] },
  { name: "strSplit", params: ["i32", "i32"], results: ["i32"] },
  { name: "strToCharArray", params: ["i32"], results: ["i32"] },
  { name: "strValueOfCharArray", params: ["i32"], results: ["i32"] },
  { name: "strInitCharArray", params: ["i32", "i32"], results: [] },
  { name: "strInitByteArray", params: ["i32", "i32"], results: [] },
  { name: "sbReverse", params: ["i32"], results: ["i32"] },
  { name: "sbDelete", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "sbInsertStr", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "sbAppendCharArray", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbAppendSb", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbSubstring", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "sbSubstringFrom", params: ["i32", "i32"], results: ["i32"] },
  { name: "sbSetLength", params: ["i32", "i32"], results: [] },
  { name: "sbInitCharArray", params: ["i32", "i32"], results: [] },
  { name: "mathSin", params: ["f64"], results: ["f64"] },
  { name: "mathCos", params: ["f64"], results: ["f64"] },
  { name: "mathTan", params: ["f64"], results: ["f64"] },
  { name: "mathAsin", params: ["f64"], results: ["f64"] },
  { name: "mathAcos", params: ["f64"], results: ["f64"] },
  { name: "mathAtan", params: ["f64"], results: ["f64"] },
  { name: "mathSinh", params: ["f64"], results: ["f64"] },
  { name: "mathCosh", params: ["f64"], results: ["f64"] },
  { name: "mathTanh", params: ["f64"], results: ["f64"] },
  { name: "mathExp", params: ["f64"], results: ["f64"] },
  { name: "mathLog", params: ["f64"], results: ["f64"] },
  { name: "mathLog10", params: ["f64"], results: ["f64"] },
  { name: "mathExpm1", params: ["f64"], results: ["f64"] },
  { name: "mathLog1p", params: ["f64"], results: ["f64"] },
  { name: "mathCbrt", params: ["f64"], results: ["f64"] },
  { name: "mathToRadians", params: ["f64"], results: ["f64"] },
  { name: "mathToDegrees", params: ["f64"], results: ["f64"] },
  { name: "mathRint", params: ["f64"], results: ["f64"] },
  { name: "mathAtan2", params: ["f64", "f64"], results: ["f64"] },
  { name: "mathHypot", params: ["f64", "f64"], results: ["f64"] },
  { name: "mathFloorF", params: ["f32"], results: ["f32"] },
  { name: "mathCeilF", params: ["f32"], results: ["f32"] },
  { name: "mathFloorDivI", params: ["i32", "i32"], results: ["i32"] },
  { name: "mathFloorModI", params: ["i32", "i32"], results: ["i32"] },
  { name: "mathCeilDivI", params: ["i32", "i32"], results: ["i32"] },
  { name: "mathCeilModI", params: ["i32", "i32"], results: ["i32"] },
  { name: "mathFloorDivJ", params: ["i64", "i64"], results: ["i64"] },
  { name: "mathFloorModJ", params: ["i64", "i64"], results: ["i64"] },
  { name: "mathCeilDivJ", params: ["i64", "i64"], results: ["i64"] },
  { name: "mathCeilModJ", params: ["i64", "i64"], results: ["i64"] },
  { name: "mathFloorDivJI", params: ["i64", "i32"], results: ["i64"] },
  { name: "mathFloorModJI", params: ["i64", "i32"], results: ["i64"] },
  { name: "mathCeilDivJI", params: ["i64", "i32"], results: ["i64"] },
  { name: "mathCeilModJI", params: ["i64", "i32"], results: ["i64"] },
  { name: "intToStringRadix", params: ["i32", "i32"], results: ["i32"] },
  { name: "longToStringRadix", params: ["i64", "i32"], results: ["i32"] },
  { name: "parseIntRadix", params: ["i32", "i32"], results: ["i32"] },
  { name: "parseLongRadix", params: ["i32", "i32"], results: ["i64"] },
  { name: "intBitCount", params: ["i32"], results: ["i32"] },
  { name: "longBitCount", params: ["i64"], results: ["i32"] },
  { name: "intSignum", params: ["i32"], results: ["i32"] },
  { name: "longSignum", params: ["i64"], results: ["i32"] },
  { name: "intNumberOfLeadingZeros", params: ["i32"], results: ["i32"] },
  { name: "intNumberOfTrailingZeros", params: ["i32"], results: ["i32"] },
  { name: "longNumberOfLeadingZeros", params: ["i64"], results: ["i32"] },
  { name: "longNumberOfTrailingZeros", params: ["i64"], results: ["i32"] },
  { name: "intToHexString", params: ["i32"], results: ["i32"] },
  { name: "intToBinaryString", params: ["i32"], results: ["i32"] },
  { name: "intToOctalString", params: ["i32"], results: ["i32"] },
  { name: "longToHexString", params: ["i64"], results: ["i32"] },
  { name: "longToBinaryString", params: ["i64"], results: ["i32"] },
  { name: "longToOctalString", params: ["i64"], results: ["i32"] },
  { name: "parseFloat", params: ["i32"], results: ["f32"] },
  { name: "parseBool", params: ["i32"], results: ["i32"] },
  { name: "charIsDigit", params: ["i32"], results: ["i32"] },
  { name: "charIsLetter", params: ["i32"], results: ["i32"] },
  { name: "charIsLetterOrDigit", params: ["i32"], results: ["i32"] },
  { name: "charIsWhitespace", params: ["i32"], results: ["i32"] },
  { name: "charToUpper", params: ["i32"], results: ["i32"] },
  { name: "charToLower", params: ["i32"], results: ["i32"] },
  { name: "excInitMsg", params: ["i32", "i32"], results: [] },
  { name: "excInitMsg2", params: ["i32", "i32", "i32"], results: [] },
  { name: "objPrintStackTrace", params: ["i32"], results: [] },
  // --- TeaVM-level classlib expansion (append-only; keep host.ts and runtimeTemplate.ts in sync) ---
  { name: "objEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "objHashCode", params: ["i32"], results: ["i32"] },
  { name: "longHashCode", params: ["i64"], results: ["i32"] },
  { name: "boolHashCode", params: ["i32"], results: ["i32"] },
  { name: "doubleHashCode", params: ["f64"], results: ["i32"] },
  { name: "floatHashCode", params: ["f32"], results: ["i32"] },
  { name: "systemArraycopy", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "systemCurrentTimeMillis", params: [], results: ["i64"] },
  { name: "systemNanoTime", params: [], results: ["i64"] },
  { name: "strGetBytes", params: ["i32"], results: ["i32"] },
  { name: "listInit", params: ["i32"], results: [] },
  { name: "listInitCap", params: ["i32", "i32"], results: [] },
  { name: "listInitColl", params: ["i32", "i32"], results: [] },
  { name: "listAdd", params: ["i32", "i32"], results: ["i32"] },
  { name: "listAddAt", params: ["i32", "i32", "i32"], results: [] },
  { name: "listAddFirst", params: ["i32", "i32"], results: [] },
  { name: "listGet", params: ["i32", "i32"], results: ["i32"] },
  { name: "listGetFirst", params: ["i32"], results: ["i32"] },
  { name: "listGetLast", params: ["i32"], results: ["i32"] },
  { name: "listSet", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "listRemoveAt", params: ["i32", "i32"], results: ["i32"] },
  { name: "listRemoveObj", params: ["i32", "i32"], results: ["i32"] },
  { name: "listRemoveFirst", params: ["i32"], results: ["i32"] },
  { name: "listRemoveLast", params: ["i32"], results: ["i32"] },
  { name: "listSize", params: ["i32"], results: ["i32"] },
  { name: "listIsEmpty", params: ["i32"], results: ["i32"] },
  { name: "listContains", params: ["i32", "i32"], results: ["i32"] },
  { name: "listIndexOf", params: ["i32", "i32"], results: ["i32"] },
  { name: "listLastIndexOf", params: ["i32", "i32"], results: ["i32"] },
  { name: "listClear", params: ["i32"], results: [] },
  { name: "listEnsure", params: ["i32", "i32"], results: [] },
  { name: "listTrim", params: ["i32"], results: [] },
  { name: "listToArray", params: ["i32"], results: ["i32"] },
  { name: "collToArrayInto", params: ["i32", "i32"], results: ["i32"] },
  { name: "listIterator", params: ["i32"], results: ["i32"] },
  { name: "listListIterator", params: ["i32"], results: ["i32"] },
  { name: "listListIteratorIdx", params: ["i32", "i32"], results: ["i32"] },
  { name: "listSubList", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "iterableIterator", params: ["i32"], results: ["i32"] },
  { name: "iterHasNext", params: ["i32"], results: ["i32"] },
  { name: "iterNext", params: ["i32"], results: ["i32"] },
  { name: "iterRemove", params: ["i32"], results: [] },
  { name: "iterHasPrev", params: ["i32"], results: ["i32"] },
  { name: "iterPrev", params: ["i32"], results: ["i32"] },
  { name: "iterNextIndex", params: ["i32"], results: ["i32"] },
  { name: "iterPrevIndex", params: ["i32"], results: ["i32"] },
  { name: "iterSet", params: ["i32", "i32"], results: [] },
  { name: "iterAdd", params: ["i32", "i32"], results: [] },
  { name: "mapInit", params: ["i32"], results: [] },
  { name: "mapInitCap", params: ["i32", "i32"], results: [] },
  { name: "mapInitColl", params: ["i32", "i32"], results: [] },
  { name: "mapPut", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "mapGet", params: ["i32", "i32"], results: ["i32"] },
  { name: "mapGetOrDefault", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "mapContainsKey", params: ["i32", "i32"], results: ["i32"] },
  { name: "mapContainsValue", params: ["i32", "i32"], results: ["i32"] },
  { name: "mapRemove", params: ["i32", "i32"], results: ["i32"] },
  { name: "mapSize", params: ["i32"], results: ["i32"] },
  { name: "mapIsEmpty", params: ["i32"], results: ["i32"] },
  { name: "mapClear", params: ["i32"], results: [] },
  { name: "mapPutAll", params: ["i32", "i32"], results: [] },
  { name: "mapKeySet", params: ["i32"], results: ["i32"] },
  { name: "mapValues", params: ["i32"], results: ["i32"] },
  { name: "mapEntrySet", params: ["i32"], results: ["i32"] },
  { name: "setInit", params: ["i32"], results: [] },
  { name: "setInitColl", params: ["i32", "i32"], results: [] },
  { name: "setAdd", params: ["i32", "i32"], results: ["i32"] },
  { name: "setContains", params: ["i32", "i32"], results: ["i32"] },
  { name: "setRemoveElem", params: ["i32", "i32"], results: ["i32"] },
  { name: "setSize", params: ["i32"], results: ["i32"] },
  { name: "setIsEmpty", params: ["i32"], results: ["i32"] },
  { name: "setClear", params: ["i32"], results: [] },
  { name: "setIterator", params: ["i32"], results: ["i32"] },
  { name: "setToArray", params: ["i32"], results: ["i32"] },
  { name: "viewIterator", params: ["i32"], results: ["i32"] },
  { name: "viewContains", params: ["i32", "i32"], results: ["i32"] },
  { name: "viewClear", params: ["i32"], results: [] },
  { name: "entryGetKey", params: ["i32"], results: ["i32"] },
  { name: "entryGetValue", params: ["i32"], results: ["i32"] },
  { name: "entrySetValue", params: ["i32", "i32"], results: ["i32"] },
  { name: "entryInit", params: ["i32", "i32", "i32"], results: [] },
  { name: "entryNew", params: ["i32", "i32"], results: ["i32"] },
  { name: "arraysAsList", params: ["i32"], results: ["i32"] },
  { name: "arraysSortIntArray", params: ["i32"], results: [] },
  { name: "arraysSortLongArray", params: ["i32"], results: [] },
  { name: "arraysSortDoubleArray", params: ["i32"], results: [] },
  { name: "arraysSortFloatArray", params: ["i32"], results: [] },
  { name: "arraysSortObjArray", params: ["i32"], results: [] },
  { name: "arraysToStringInt", params: ["i32"], results: ["i32"] },
  { name: "arraysToStringLong", params: ["i32"], results: ["i32"] },
  { name: "arraysToStringDouble", params: ["i32"], results: ["i32"] },
  { name: "arraysToStringFloat", params: ["i32"], results: ["i32"] },
  { name: "arraysToStringObj", params: ["i32"], results: ["i32"] },
  { name: "arraysEqualsInt", params: ["i32", "i32"], results: ["i32"] },
  { name: "arraysEqualsObj", params: ["i32", "i32"], results: ["i32"] },
  { name: "collSortList", params: ["i32"], results: [] },
  { name: "collReverseList", params: ["i32"], results: [] },
  { name: "collShuffle", params: ["i32", "i32"], results: [] },
  { name: "collShuffleOwn", params: ["i32"], results: [] },
  { name: "collEmptyList", params: [], results: ["i32"] },
  { name: "collSingletonList", params: ["i32"], results: ["i32"] },
  { name: "objectsRequireNonNull", params: ["i32"], results: ["i32"] },
  { name: "objectsToStringDef", params: ["i32", "i32"], results: ["i32"] },
  { name: "objectsHashArray", params: ["i32"], results: ["i32"] },
  { name: "randomInit0", params: ["i32"], results: [] },
  { name: "randomInitSeed", params: ["i32", "i64"], results: [] },
  { name: "randomNextInt", params: ["i32"], results: ["i32"] },
  { name: "randomNextIntBound", params: ["i32", "i32"], results: ["i32"] },
  { name: "randomNextLong", params: ["i32"], results: ["i64"] },
  { name: "randomNextDouble", params: ["i32"], results: ["f64"] },
  { name: "randomNextFloat", params: ["i32"], results: ["f32"] },
  { name: "randomNextBoolean", params: ["i32"], results: ["i32"] },
  { name: "randomNextBytes", params: ["i32", "i32"], results: [] },
  { name: "tokenizerInit", params: ["i32", "i32"], results: [] },
  { name: "tokenizerInitDelims", params: ["i32", "i32", "i32"], results: [] },
  { name: "tokenizerInitDelimsRet", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "tokenizerHasMore", params: ["i32"], results: ["i32"] },
  { name: "tokenizerNext", params: ["i32"], results: ["i32"] },
  { name: "tokenizerCount", params: ["i32"], results: ["i32"] },
  { name: "optionalOf", params: ["i32"], results: ["i32"] },
  { name: "optionalOfNullable", params: ["i32"], results: ["i32"] },
  { name: "optionalEmpty", params: [], results: ["i32"] },
  { name: "optionalIsPresent", params: ["i32"], results: ["i32"] },
  { name: "optionalGet", params: ["i32"], results: ["i32"] },
  { name: "optionalOrElse", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintInitStr", params: ["i32", "i32"], results: [] },
  { name: "bigintInitLong", params: ["i32", "i64"], results: [] },
  { name: "bigintValueOf", params: ["i64"], results: ["i32"] },
  { name: "bigintAdd", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintSub", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintMul", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintDiv", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintRem", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintNegate", params: ["i32"], results: ["i32"] },
  { name: "bigintAbs", params: ["i32"], results: ["i32"] },
  { name: "bigintCompare", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintSignum", params: ["i32"], results: ["i32"] },
  { name: "bigintToString", params: ["i32"], results: ["i32"] },
  { name: "bigintIntValue", params: ["i32"], results: ["i32"] },
  { name: "bigintLongValue", params: ["i32"], results: ["i64"] },
  { name: "bigintPow", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintShiftLeft", params: ["i32", "i32"], results: ["i32"] },
  { name: "bigintShiftRight", params: ["i32", "i32"], results: ["i32"] },
  { name: "baosInit", params: ["i32"], results: [] },
  { name: "baosInitCap", params: ["i32", "i32"], results: [] },
  { name: "baosWriteInt", params: ["i32", "i32"], results: [] },
  { name: "baosWriteBytes", params: ["i32", "i32"], results: [] },
  { name: "baosWriteBytesOff", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "baosToArray", params: ["i32"], results: ["i32"] },
  { name: "baosSize", params: ["i32"], results: ["i32"] },
  { name: "baosToString", params: ["i32"], results: ["i32"] },
  { name: "baosReset", params: ["i32"], results: [] },
  { name: "baisInit", params: ["i32", "i32"], results: [] },
  { name: "baisInitOff", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "baisRead", params: ["i32"], results: ["i32"] },
  { name: "baisReadBytes", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "baisAvailable", params: ["i32"], results: ["i32"] },
  { name: "baisSkip", params: ["i32", "i64"], results: ["i64"] },
  { name: "sreaderInit", params: ["i32", "i32"], results: [] },
  { name: "sreaderRead", params: ["i32"], results: ["i32"] },
  { name: "sreaderReadChars", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "sreaderReady", params: ["i32"], results: ["i32"] },
  { name: "swriterInit", params: ["i32"], results: [] },
  { name: "swriterWriteStr", params: ["i32", "i32"], results: [] },
  { name: "swriterWriteInt", params: ["i32", "i32"], results: [] },
  { name: "swriterWriteChars", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "swriterString", params: ["i32"], results: ["i32"] },
  { name: "breaderInit", params: ["i32", "i32"], results: [] },
  { name: "breaderReadLine", params: ["i32"], results: ["i32"] },
  { name: "breaderReadChar", params: ["i32"], results: ["i32"] },
  { name: "pwriterInitStream", params: ["i32", "i32"], results: [] },
  { name: "pwriterInitWriter", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintStr", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintInt", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintLong", params: ["i32", "i64"], results: [] },
  { name: "pwriterPrintDouble", params: ["i32", "f64"], results: [] },
  { name: "pwriterPrintBool", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintChar", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintObj", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintlnStr", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintlnInt", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintlnLong", params: ["i32", "i64"], results: [] },
  { name: "pwriterPrintlnDouble", params: ["i32", "f64"], results: [] },
  { name: "pwriterPrintlnBool", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintlnChar", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintlnObj", params: ["i32", "i32"], results: [] },
  { name: "pwriterPrintln0", params: ["i32"], results: [] },  { name: "listAddLast", params: ["i32", "i32"], results: [] },
  { name: "tokenizerNextDelims", params: ["i32", "i32"], results: ["i32"] },
  { name: "swriterWriteFullArray", params: ["i32", "i32"], results: [] },
  { name: "swriterGetBuffer", params: ["i32"], results: ["i32"] },
  // --- networking bridge (sync XHR HTTP + WebSocket-style socket gateway) ---
  { name: "raiseUnsupported", params: ["i32"], results: [] },
  { name: "urlOpenStream", params: ["i32"], results: ["i32"] },
  { name: "urlOpenConnection", params: ["i32"], results: ["i32"] },
  { name: "urlConnAlloc", params: ["i32", "i32"], results: [] },
  { name: "urlOpenConnectionProxy", params: ["i32", "i32"], results: ["i32"] },
  { name: "connConnect", params: ["i32"], results: [] },
  { name: "connGetInputStream", params: ["i32"], results: ["i32"] },
  { name: "connGetErrorStream", params: ["i32"], results: ["i32"] },
  { name: "connGetOutputStream", params: ["i32"], results: ["i32"] },
  { name: "connGetURL", params: ["i32"], results: ["i32"] },
  { name: "connGetResponseCode", params: ["i32"], results: ["i32"] },
  { name: "connGetResponseMessage", params: ["i32"], results: ["i32"] },
  { name: "connSetRequestMethod", params: ["i32", "i32"], results: [] },
  { name: "connGetRequestMethod", params: ["i32"], results: ["i32"] },
  { name: "connSetRequestProperty", params: ["i32", "i32", "i32"], results: [] },
  { name: "connAddRequestProperty", params: ["i32", "i32", "i32"], results: [] },
  { name: "connGetRequestProperty", params: ["i32", "i32"], results: ["i32"] },
  { name: "connSetDoOutput", params: ["i32", "i32"], results: [] },
  { name: "connGetDoOutput", params: ["i32"], results: ["i32"] },
  { name: "connSetDoInput", params: ["i32", "i32"], results: [] },
  { name: "connSetUseCaches", params: ["i32", "i32"], results: [] },
  { name: "connSetConnectTimeout", params: ["i32", "i32"], results: [] },
  { name: "connSetReadTimeout", params: ["i32", "i32"], results: [] },
  { name: "connGetHeaderField", params: ["i32", "i32"], results: ["i32"] },
  { name: "connGetHeaderFieldKey", params: ["i32", "i32"], results: ["i32"] },
  { name: "connGetHeaderFieldAt", params: ["i32", "i32"], results: ["i32"] },
  { name: "connGetHeaderFields", params: ["i32"], results: ["i32"] },
  { name: "connGetContentType", params: ["i32"], results: ["i32"] },
  { name: "connGetContentLength", params: ["i32"], results: ["i32"] },
  { name: "connGetContentLengthLong", params: ["i32"], results: ["i64"] },
  { name: "connGetContentEncoding", params: ["i32"], results: ["i32"] },
  { name: "connGetLastModified", params: ["i32"], results: ["i64"] },
  { name: "connGetDate", params: ["i32"], results: ["i64"] },
  { name: "connGetExpiration", params: ["i32"], results: ["i64"] },
  { name: "connDisconnect", params: ["i32"], results: [] },
  { name: "connUsingProxy", params: ["i32"], results: ["i32"] },
  { name: "httpGetInstanceFollowRedirects", params: [], results: ["i32"] },
  { name: "httpSetInstanceFollowRedirects", params: ["i32"], results: [] },
  { name: "sockInitEmpty", params: ["i32"], results: [] },
  { name: "sockInitHostPort", params: ["i32", "i32", "i32"], results: [] },
  { name: "sockInitAddrPort", params: ["i32", "i32", "i32"], results: [] },
  { name: "sockInitHostPortBind", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "sockInitAddrPortBind", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "sockConnectAddr", params: ["i32", "i32"], results: [] },
  { name: "sockConnectAddrTimeout", params: ["i32", "i32", "i32"], results: [] },
  { name: "sockGetInputStream", params: ["i32"], results: ["i32"] },
  { name: "sockGetOutputStream", params: ["i32"], results: ["i32"] },
  { name: "sockClose", params: ["i32"], results: [] },
  { name: "sockIsClosed", params: ["i32"], results: ["i32"] },
  { name: "sockIsConnected", params: ["i32"], results: ["i32"] },
  { name: "sockGetInetAddress", params: ["i32"], results: ["i32"] },
  { name: "sockGetPort", params: ["i32"], results: ["i32"] },
  { name: "sockGetLocalPort", params: ["i32"], results: ["i32"] },
  { name: "sockGetRemoteSocketAddress", params: ["i32"], results: ["i32"] },
  { name: "sockSetTcpNoDelay", params: ["i32", "i32"], results: [] },
  { name: "sockSetSoTimeout", params: ["i32", "i32"], results: [] },
  { name: "sockShutdownInput", params: ["i32"], results: [] },
  { name: "sockShutdownOutput", params: ["i32"], results: [] },
  { name: "sockToString", params: ["i32"], results: ["i32"] },
  { name: "inetGetByName", params: ["i32"], results: ["i32"] },
  { name: "inetGetLocalHost", params: [], results: ["i32"] },
  { name: "inetGetHostName", params: ["i32"], results: ["i32"] },
  { name: "inetGetHostAddress", params: ["i32"], results: ["i32"] },
  { name: "inetToString", params: ["i32"], results: ["i32"] },
  { name: "inetEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "inetHashCode", params: ["i32"], results: ["i32"] },
  { name: "isaInitHostPort", params: ["i32", "i32", "i32"], results: [] },
  { name: "isaInitAddrPort", params: ["i32", "i32", "i32"], results: [] },
  { name: "isaInitPort", params: ["i32", "i32"], results: [] },
  { name: "isaGetHostString", params: ["i32"], results: ["i32"] },
  { name: "isaGetHostName", params: ["i32"], results: ["i32"] },
  { name: "isaGetPort", params: ["i32"], results: ["i32"] },
  { name: "isaToString", params: ["i32"], results: ["i32"] },
  // --- java.io.File family (in-memory VFS) ---
  { name: "fileInitPath", params: ["i32", "i32"], results: [] },
  { name: "fileInitParentChild", params: ["i32", "i32", "i32"], results: [] },
  { name: "fileInitParentFileChild", params: ["i32", "i32", "i32"], results: [] },
  { name: "fileGetPath", params: ["i32"], results: ["i32"] },
  { name: "fileGetName", params: ["i32"], results: ["i32"] },
  { name: "fileGetParent", params: ["i32"], results: ["i32"] },
  { name: "fileGetParentFile", params: ["i32"], results: ["i32"] },
  { name: "fileGetAbsPath", params: ["i32"], results: ["i32"] },
  { name: "fileExists", params: ["i32"], results: ["i32"] },
  { name: "fileIsFile", params: ["i32"], results: ["i32"] },
  { name: "fileIsDirectory", params: ["i32"], results: ["i32"] },
  { name: "fileLength", params: ["i32"], results: ["i64"] },
  { name: "fileDelete", params: ["i32"], results: ["i32"] },
  { name: "fileMkdir", params: ["i32"], results: ["i32"] },
  { name: "fileMkdirs", params: ["i32"], results: ["i32"] },
  { name: "fileRenameTo", params: ["i32", "i32"], results: ["i32"] },
  { name: "fileListStr", params: ["i32"], results: ["i32"] },
  { name: "fileCanRead", params: ["i32"], results: ["i32"] },
  { name: "fileCanWrite", params: ["i32"], results: ["i32"] },
  { name: "fileCanExecute", params: ["i32"], results: ["i32"] },
  { name: "fileCreateNewFile", params: ["i32"], results: ["i32"] },
  { name: "fileLastModified", params: ["i32"], results: ["i64"] },
  { name: "fileToString", params: ["i32"], results: ["i32"] },
  { name: "fileEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "fileHashCode", params: ["i32"], results: ["i32"] },
  { name: "fileCompareTo", params: ["i32", "i32"], results: ["i32"] },
  { name: "fisInitPath", params: ["i32", "i32"], results: [] },
  { name: "fisInitFile", params: ["i32", "i32"], results: [] },
  { name: "fisRead", params: ["i32"], results: ["i32"] },
  { name: "fisReadBytes", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "fisReadAll", params: ["i32", "i32"], results: ["i32"] },
  { name: "fisAvailable", params: ["i32"], results: ["i32"] },
  { name: "fisClose", params: ["i32"], results: [] },
  { name: "fisSkip", params: ["i32", "i64"], results: ["i64"] },
  { name: "fosInitPath", params: ["i32", "i32"], results: [] },
  { name: "fosInitPathAppend", params: ["i32", "i32", "i32"], results: [] },
  { name: "fosInitFile", params: ["i32", "i32"], results: [] },
  { name: "fosInitFileAppend", params: ["i32", "i32", "i32"], results: [] },
  { name: "fosWriteInt", params: ["i32", "i32"], results: [] },
  { name: "fosWriteBytes", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "fosWriteAll", params: ["i32", "i32"], results: [] },
  { name: "fosFlush", params: ["i32"], results: [] },
  { name: "fosClose", params: ["i32"], results: [] },
  { name: "rafInitPath", params: ["i32", "i32", "i32"], results: [] },
  { name: "rafInitFile", params: ["i32", "i32", "i32"], results: [] },
  { name: "rafRead", params: ["i32"], results: ["i32"] },
  { name: "rafReadBytes", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "rafReadAll", params: ["i32", "i32"], results: ["i32"] },
  { name: "rafWriteInt", params: ["i32", "i32"], results: [] },
  { name: "rafWriteBytes", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "rafWriteAll", params: ["i32", "i32"], results: [] },
  { name: "rafSeek", params: ["i32", "i64"], results: [] },
  { name: "rafPos", params: ["i32"], results: ["i64"] },
  { name: "rafLength", params: ["i32"], results: ["i64"] },
  { name: "rafSetLength", params: ["i32", "i64"], results: [] },
  { name: "rafClose", params: ["i32"], results: [] },
  // --- java.net.URL value semantics (no connections) ---
  { name: "urlInitSpec", params: ["i32", "i32"], results: [] },
  { name: "urlInit3", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "urlInitCtx", params: ["i32", "i32", "i32"], results: [] },
  { name: "urlGetProtocol", params: ["i32"], results: ["i32"] },
  { name: "urlGetHost", params: ["i32"], results: ["i32"] },
  { name: "urlGetPort", params: ["i32"], results: ["i32"] },
  { name: "urlGetDefaultPort", params: ["i32"], results: ["i32"] },
  { name: "urlGetPath", params: ["i32"], results: ["i32"] },
  { name: "urlGetFile", params: ["i32"], results: ["i32"] },
  { name: "urlGetQuery", params: ["i32"], results: ["i32"] },
  { name: "urlGetRef", params: ["i32"], results: ["i32"] },
  { name: "urlGetAuthority", params: ["i32"], results: ["i32"] },
  { name: "urlGetUserInfo", params: ["i32"], results: ["i32"] },
  { name: "urlToString", params: ["i32"], results: ["i32"] },
  { name: "urlEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "urlHashCode", params: ["i32"], results: ["i32"] },
  { name: "urlSameFile", params: ["i32", "i32"], results: ["i32"] },
  // --- java.awt value classes (heap fields x/y/width/height) ---
  { name: "pointInit", params: ["i32"], results: [] },
  { name: "pointInitXY", params: ["i32", "i32", "i32"], results: [] },
  { name: "pointInitPoint", params: ["i32", "i32"], results: [] },
  { name: "pointMove", params: ["i32", "i32", "i32"], results: [] },
  { name: "pointTranslate", params: ["i32", "i32", "i32"], results: [] },
  { name: "pointGetLocation", params: ["i32"], results: ["i32"] },
  { name: "pointSetLocationXY", params: ["i32", "i32", "i32"], results: [] },
  { name: "pointSetLocationPoint", params: ["i32", "i32"], results: [] },
  { name: "pointSetLocationDD", params: ["i32", "f64", "f64"], results: [] },
  { name: "pointGetX", params: ["i32"], results: ["f64"] },
  { name: "pointGetY", params: ["i32"], results: ["f64"] },
  { name: "pointEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "pointHashCode", params: ["i32"], results: ["i32"] },
  { name: "pointToString", params: ["i32"], results: ["i32"] },
  { name: "dimInit", params: ["i32"], results: [] },
  { name: "dimInitWH", params: ["i32", "i32", "i32"], results: [] },
  { name: "dimInitDim", params: ["i32", "i32"], results: [] },
  { name: "dimSetSizeWH", params: ["i32", "i32", "i32"], results: [] },
  { name: "dimSetSizeDim", params: ["i32", "i32"], results: [] },
  { name: "dimSetSizeDD", params: ["i32", "f64", "f64"], results: [] },
  { name: "dimGetSize", params: ["i32"], results: ["i32"] },
  { name: "dimGetWidth", params: ["i32"], results: ["f64"] },
  { name: "dimGetHeight", params: ["i32"], results: ["f64"] },
  { name: "dimEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "dimHashCode", params: ["i32"], results: ["i32"] },
  { name: "dimToString", params: ["i32"], results: ["i32"] },
  // ---- headless AWT/Swing subset (GUI wave) ----
  { name: "bufImgInit", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "bufImgInitType", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "bufImgGetWidth", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetHeight", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetType", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetRGB", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "bufImgSetRGB", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "bufImgGetRGBArr", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "bufImgSetRGBArr", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "bufImgGetGraphics", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetRaster", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetColorModel", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetData", params: ["i32"], results: ["i32"] },
  { name: "bufImgFlush", params: ["i32"], results: [] },
  { name: "canvasGetGraphics", params: ["i32"], results: ["i32"] },
  { name: "canvasPaint", params: ["i32", "i32"], results: [] },
  { name: "compGetWidth", params: ["i32"], results: ["i32"] },
  { name: "compGetHeight", params: ["i32"], results: ["i32"] },
  { name: "compGetSize", params: ["i32"], results: ["i32"] },
  { name: "compGetPreferredSize", params: ["i32"], results: ["i32"] },
  { name: "compGetMinimumSize", params: ["i32"], results: ["i32"] },
  { name: "compGetLocation", params: ["i32"], results: ["i32"] },
  { name: "compGetBackground", params: ["i32"], results: ["i32"] },
  { name: "compGetForeground", params: ["i32"], results: ["i32"] },
  { name: "compSetSizeWH", params: ["i32", "i32", "i32"], results: [] },
  { name: "compSetSizeDim", params: ["i32", "i32"], results: [] },
  { name: "compSetLocationXY", params: ["i32", "i32", "i32"], results: [] },
  { name: "compSetLocationPt", params: ["i32", "i32"], results: [] },
  { name: "compSetBoundsXYWH", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "compSetBoundsRect", params: ["i32", "i32"], results: [] },
  { name: "compGetX", params: ["i32"], results: ["i32"] },
  { name: "compGetY", params: ["i32"], results: ["i32"] },
  { name: "compSetBackground", params: ["i32", "i32"], results: [] },
  { name: "compSetForeground", params: ["i32", "i32"], results: [] },
  { name: "compSetVisible", params: ["i32", "i32"], results: [] },
  { name: "compIsVisible", params: ["i32"], results: ["i32"] },
  { name: "compIsShowing", params: ["i32"], results: ["i32"] },
  { name: "compGetBounds", params: ["i32"], results: ["i32"] },
  { name: "compGetParent", params: ["i32"], results: ["i32"] },
  { name: "compGetGraphicsConfiguration", params: ["i32"], results: ["i32"] },
  { name: "compRepaint", params: ["i32"], results: [] },
  { name: "compRepaintArgs", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "compRepaintRect", params: ["i32", "i32"], results: [] },
  { name: "compValidate", params: ["i32"], results: [] },
  { name: "compInvalidate", params: ["i32"], results: [] },
  { name: "compRequestFocus", params: ["i32"], results: [] },
  { name: "compGetName", params: ["i32"], results: ["i32"] },
  { name: "compSetName", params: ["i32", "i32"], results: [] },
  { name: "compIsEnabled", params: ["i32"], results: ["i32"] },
  { name: "compSetEnabled", params: ["i32", "i32"], results: [] },
  { name: "compIsFocusable", params: ["i32"], results: ["i32"] },
  { name: "compGetFont", params: ["i32"], results: ["i32"] },
  { name: "compGetTreeLock", params: ["i32"], results: ["i32"] },
  { name: "compGetToolkit", params: ["i32"], results: ["i32"] },
  { name: "compGetComponentOrientation", params: ["i32"], results: ["i32"] },
  { name: "compToString", params: ["i32"], results: ["i32"] },
  { name: "contAdd", params: ["i32", "i32"], results: ["i32"] },
  { name: "contAddIdx", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "contAddConstr", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "contRemove", params: ["i32", "i32"], results: [] },
  { name: "contRemoveAll", params: ["i32"], results: [] },
  { name: "contGetComponentCount", params: ["i32"], results: ["i32"] },
  { name: "contGetComponent", params: ["i32", "i32"], results: ["i32"] },
  { name: "contGetComponents", params: ["i32"], results: ["i32"] },
  { name: "contDoLayout", params: ["i32"], results: [] },
  { name: "contGetLayout", params: ["i32"], results: ["i32"] },
  { name: "contSetLayout", params: ["i32", "i32"], results: [] },
  { name: "contIsAncestorOf", params: ["i32", "i32"], results: ["i32"] },
  { name: "gfxDrawLine", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxDrawRect", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxFillRect", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxClearRect", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxDrawOval", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxFillOval", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxDrawArc", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxFillArc", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxDrawString", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxFillPolygon", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxDrawPolygon", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxCopyArea", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxSetColor", params: ["i32", "i32"], results: [] },
  { name: "gfxGetColor", params: ["i32"], results: ["i32"] },
  { name: "gfxSetPaintMode", params: ["i32"], results: [] },
  { name: "gfxSetXORMode", params: ["i32", "i32"], results: [] },
  { name: "gfxSetFont", params: ["i32", "i32"], results: [] },
  { name: "gfxGetFont", params: ["i32"], results: ["i32"] },
  { name: "gfxGetClipBounds", params: ["i32"], results: ["i32"] },
  { name: "gfxGetClip", params: ["i32"], results: ["i32"] },
  { name: "gfxClipRect", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxSetClipXYWH", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxSetClipShape", params: ["i32", "i32"], results: [] },
  { name: "gfxTranslate", params: ["i32", "i32", "i32"], results: [] },
  { name: "gfxCreate", params: ["i32"], results: ["i32"] },
  { name: "gfxCreateXYWH", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDispose", params: ["i32"], results: [] },
  { name: "gfxFinalize", params: ["i32"], results: [] },
  { name: "gfxGetTransform", params: ["i32"], results: ["i32"] },
  { name: "gfxSetTransform", params: ["i32", "i32"], results: [] },
  { name: "gfxGetStroke", params: ["i32"], results: ["i32"] },
  { name: "gfxSetStroke", params: ["i32", "i32"], results: [] },
  { name: "gfxSetRenderingHint", params: ["i32", "i32", "i32"], results: [] },
  { name: "gfxGetRenderingHint", params: ["i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage5", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage6", params: ["i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage7", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage8", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage9", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage10", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage11", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImage12", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawImageObs", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxDrawRenderedImage", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "mouseInfoGetPtrInfo", params: [], results: ["i32"] },
  { name: "mouseInfoGetNumButtons", params: [], results: ["i32"] },
  { name: "mouseInfoGetNumberOfButtons", params: [], results: ["i32"] },
  { name: "ptrInfoInit", params: ["i32", "i32", "i32"], results: [] },
  { name: "ptrInfoGetPoint", params: ["i32"], results: ["i32"] },
  { name: "ptrInfoGetDeviceNumber", params: ["i32"], results: ["i32"] },
  { name: "robotInit", params: ["i32"], results: [] },
  { name: "robotInitGC", params: ["i32", "i32"], results: [] },
  { name: "robotCreateScreenCapture", params: ["i32", "i32"], results: ["i32"] },
  { name: "robotGetPixelColor", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "robotMouseMove", params: ["i32", "i32", "i32"], results: [] },
  { name: "robotMousePress", params: ["i32", "i32"], results: [] },
  { name: "robotMouseRelease", params: ["i32", "i32"], results: [] },
  { name: "robotMouseWheel", params: ["i32", "i32"], results: [] },
  { name: "robotKeyPress", params: ["i32", "i32"], results: [] },
  { name: "robotKeyRelease", params: ["i32", "i32"], results: [] },
  { name: "robotDelay", params: ["i32", "i32"], results: [] },
  { name: "robotIsAutoDelay", params: ["i32"], results: ["i32"] },
  { name: "robotSetAutoDelay", params: ["i32", "i32"], results: [] },
  { name: "robotSetAutoWaitForIdle", params: ["i32", "i32"], results: [] },
  { name: "robotWaitForIdle", params: ["i32"], results: [] },
  { name: "robotGetAutoDelay", params: ["i32"], results: ["i32"] },
  { name: "robotGetAutoWaitForIdle", params: ["i32"], results: ["i32"] },
  { name: "optPaneShowMsg", params: ["i32", "i32"], results: [] },
  { name: "optPaneShowMsgIcon", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "optPaneShowMsgOpt", params: ["i32", "i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "optPaneShowConfirm", params: ["i32", "i32"], results: ["i32"] },
  { name: "optPaneShowConfirmIO", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneShowConfirmIOOpt", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneShowConfirmIOOptT", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneShowInput", params: ["i32", "i32"], results: ["i32"] },
  { name: "optPaneShowInputSel", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneShowInputOpt", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneShowInputOptObj", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneShowOption", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneCreateDialog", params: ["i32", "i32"], results: ["i32"] },
  { name: "optPaneCreateDialogT", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "optPaneGetValue", params: ["i32"], results: ["i32"] },
  { name: "optPaneGetOptions", params: ["i32"], results: ["i32"] },
  { name: "optPaneGetInitialValue", params: ["i32"], results: ["i32"] },
  { name: "optPaneSetValue", params: ["i32", "i32"], results: [] },
  { name: "optPaneSetOptions", params: ["i32", "i32"], results: [] },
  { name: "optPaneSetInitialValue", params: ["i32", "i32"], results: [] },
  { name: "optPaneGetMessage", params: ["i32"], results: ["i32"] },
  { name: "optPaneSetMessage", params: ["i32", "i32"], results: [] },
  { name: "optPaneGetMessageType", params: ["i32"], results: ["i32"] },
  { name: "optPaneSetMessageType", params: ["i32"], results: [] },
  { name: "optPaneGetOptionType", params: ["i32"], results: ["i32"] },
  { name: "optPaneSetOptionType", params: ["i32", "i32"], results: [] },
  { name: "uiMgrGet", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGet2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetBoolean", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetBoolean2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetInt", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetInt2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetString", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetString2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetColor", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetColor2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetFont", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetFont2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetIcon", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetIcon2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetBorder", params: ["i32"], results: ["i32"] },
  { name: "uiMgrGetBorder2", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrPut", params: ["i32", "i32"], results: ["i32"] },
  { name: "uiMgrGetDefaults", params: [], results: ["i32"] },
  { name: "uiMgrGetInstalledLookAndFeels", params: [], results: ["i32"] },
  { name: "uiMgrGetLookAndFeel", params: [], results: ["i32"] },
  { name: "uiMgrSetLookAndFeelS", params: ["i32"], results: [] },
  { name: "uiMgrSetLookAndFeelC", params: ["i32"], results: [] },
  { name: "uiMgrGetSystemLookAndFeelClassName", params: [], results: ["i32"] },
  { name: "uiMgrGetCrossPlatformLookAndFeelClassName", params: [], results: ["i32"] },
  { name: "borderLayoutInit", params: ["i32", "i32", "i32"], results: [] },
  { name: "borderLayoutInit0", params: ["i32"], results: [] },
  { name: "borderLayoutGetHgap", params: ["i32"], results: ["i32"] },
  { name: "borderLayoutGetVgap", params: ["i32"], results: ["i32"] },
  { name: "borderLayoutSetHgap", params: ["i32", "i32"], results: [] },
  { name: "borderLayoutSetVgap", params: ["i32", "i32"], results: [] },
  { name: "borderLayoutToString", params: ["i32"], results: ["i32"] },
  { name: "chooserInit", params: ["i32"], results: [] },
  { name: "chooserInitPath", params: ["i32", "i32"], results: [] },
  { name: "chooserInitFile", params: ["i32", "i32"], results: [] },
  { name: "chooserShowOpenDialog", params: ["i32", "i32"], results: ["i32"] },
  { name: "chooserShowSaveDialog", params: ["i32", "i32"], results: ["i32"] },
  { name: "chooserShowDialog", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "chooserGetSelectedFile", params: ["i32"], results: ["i32"] },
  { name: "chooserSetSelectedFile", params: ["i32", "i32"], results: [] },
  { name: "chooserGetSelectedFiles", params: ["i32"], results: ["i32"] },
  { name: "chooserSetSelectedFiles", params: ["i32", "i32"], results: [] },
  { name: "chooserGetCurrentDirectory", params: ["i32"], results: ["i32"] },
  { name: "chooserSetCurrentDirectory", params: ["i32", "i32"], results: [] },
  { name: "chooserGetFileFilter", params: ["i32"], results: ["i32"] },
  { name: "chooserSetFileFilter", params: ["i32", "i32"], results: [] },
  { name: "chooserGetFileSelectionMode", params: ["i32"], results: ["i32"] },
  { name: "chooserSetFileSelectionMode", params: ["i32", "i32"], results: [] },
  { name: "chooserIsMultiSelectionEnabled", params: ["i32"], results: ["i32"] },
  { name: "chooserSetMultiSelectionEnabled", params: ["i32", "i32"], results: [] },
  { name: "chooserGetDialogTitle", params: ["i32"], results: ["i32"] },
  { name: "chooserSetDialogTitle", params: ["i32", "i32"], results: [] },
  { name: "chooserGetDialogType", params: ["i32"], results: ["i32"] },
  { name: "chooserSetDialogType", params: ["i32", "i32"], results: [] },
  { name: "chooserApproveSelection", params: ["i32"], results: [] },
  { name: "chooserCancelSelection", params: ["i32"], results: [] },
  { name: "chooserRescanCurrentDirectory", params: ["i32"], results: [] },
  { name: "chooserSetFileView", params: ["i32", "i32"], results: [] },
  { name: "chooserEnsuredSelectedFileIsValid", params: ["i32"], results: ["i32"] },
  { name: "chooserGetAccessory", params: ["i32"], results: ["i32"] },
  { name: "chooserSetAccessory", params: ["i32", "i32"], results: [] },
  { name: "fnFilterInit", params: ["i32", "i32"], results: [] },
  { name: "fnFilterInitDesc", params: ["i32", "i32", "i32"], results: [] },
  { name: "fnFilterAccept", params: ["i32", "i32"], results: ["i32"] },
  { name: "fnFilterGetDescription", params: ["i32"], results: ["i32"] },
  { name: "fnFilterGetExtensions", params: ["i32"], results: ["i32"] },
  { name: "fnFilterSetExtensions", params: ["i32", "i32"], results: [] },
  { name: "fnFilterSetDescription", params: ["i32", "i32"], results: [] },
  { name: "swingIsEventDispatchThread", params: [], results: ["i32"] },
  { name: "colorInit", params: ["i32", "i32"], results: [] },
  { name: "colorInitRGB", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "colorInitF", params: ["i32", "f32", "f32", "f32"], results: [] },
  { name: "colorInitF4", params: ["i32", "f32", "f32", "f32", "f32"], results: [] },
  { name: "colorGetRGB", params: ["i32"], results: ["i32"] },
  { name: "colorGetRed", params: ["i32"], results: ["i32"] },
  { name: "colorGetGreen", params: ["i32"], results: ["i32"] },
  { name: "colorGetBlue", params: ["i32"], results: ["i32"] },
  { name: "colorGetAlpha", params: ["i32"], results: ["i32"] },
  { name: "colorBrighter", params: ["i32"], results: ["i32"] },
  { name: "colorDarker", params: ["i32"], results: ["i32"] },
  { name: "colorEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "colorHashCode", params: ["i32"], results: ["i32"] },
  { name: "colorToString", params: ["i32"], results: ["i32"] },
  { name: "colorGetHSBColor", params: ["i32", "f32", "f32", "f32"], results: ["i32"] },
  { name: "colorDecode", params: ["i32"], results: ["i32"] },
  { name: "colorGetColor", params: ["i32"], results: ["i32"] },
  { name: "colorGetColorDef", params: ["i32", "i32"], results: ["i32"] },
  // ---- Java serialization subset ----
  { name: "oosInit", params: ["i32", "i32"], results: [] },
  { name: "oosWriteObject", params: ["i32", "i32"], results: [] },
  { name: "oosWriteInt", params: ["i32", "i32"], results: [] },
  { name: "oosWriteLong", params: ["i32", "i64"], results: [] },
  { name: "oosWriteDouble", params: ["i32", "f64"], results: [] },
  { name: "oosWriteFloat", params: ["i32", "f32"], results: [] },
  { name: "oosWriteBoolean", params: ["i32", "i32"], results: [] },
  { name: "oosWriteByte", params: ["i32", "i32"], results: [] },
  { name: "oosWriteChar", params: ["i32", "i32"], results: [] },
  { name: "oosWriteShort", params: ["i32", "i32"], results: [] },
  { name: "oosWrite", params: ["i32", "i32"], results: [] },
  { name: "oosWriteBytes", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "oosWriteUTF", params: ["i32", "i32"], results: [] },
  { name: "oosFlush", params: ["i32"], results: [] },
  { name: "oosClose", params: ["i32"], results: [] },
  { name: "oosReset", params: ["i32"], results: [] },
  { name: "oisInit", params: ["i32", "i32"], results: [] },
  { name: "oisReadObject", params: ["i32"], results: ["i32"] },
  { name: "oisReadInt", params: ["i32"], results: ["i32"] },
  { name: "oisReadLong", params: ["i32"], results: ["i64"] },
  { name: "oisReadDouble", params: ["i32"], results: ["f64"] },
  { name: "oisReadFloat", params: ["i32"], results: ["f32"] },
  { name: "oisReadBoolean", params: ["i32"], results: ["i32"] },
  { name: "oisReadByte", params: ["i32"], results: ["i32"] },
  { name: "oisReadChar", params: ["i32"], results: ["i32"] },
  { name: "oisReadShort", params: ["i32"], results: ["i32"] },
  { name: "oisRead", params: ["i32"], results: ["i32"] },
  { name: "oisReadBytes", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "oisReadUTF", params: ["i32"], results: ["i32"] },
  { name: "oisAvailable", params: ["i32"], results: ["i32"] },
  { name: "oisClose", params: ["i32"], results: [] },
  { name: "oisSkip", params: ["i32", "i64"], results: ["i64"] },
  { name: "oisMark", params: ["i32", "i32"], results: [] },
  { name: "oisResetMark", params: ["i32"], results: [] },
  { name: "oisMarkSupported", params: ["i32"], results: ["i32"] },
  { name: "rectInit", params: ["i32"], results: [] },
  { name: "rectInit4", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "rectInitRect", params: ["i32", "i32"], results: [] },
  { name: "rectInitPD", params: ["i32", "i32", "i32"], results: [] },
  { name: "rectInitPt", params: ["i32", "i32"], results: [] },
  { name: "rectToString", params: ["i32"], results: ["i32"] },
  { name: "rectEquals", params: ["i32", "i32"], results: ["i32"] },
  { name: "rectHashCode", params: ["i32"], results: ["i32"] },
  { name: "rectGetSize", params: ["i32"], results: ["i32"] },
  { name: "rectGetLocation", params: ["i32"], results: ["i32"] },
  { name: "rectGetBounds", params: ["i32"], results: ["i32"] },
  { name: "rectGetCenterPoint", params: ["i32"], results: ["i32"] },
  { name: "rectSetBounds4", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "rectSetBoundsRect", params: ["i32", "i32"], results: [] },
  { name: "rectSetLocationXY", params: ["i32", "i32", "i32"], results: [] },
  { name: "rectSetLocationPt", params: ["i32", "i32"], results: [] },
  { name: "rectSetSizeWH", params: ["i32", "i32", "i32"], results: [] },
  { name: "rectSetSizeDim", params: ["i32", "i32"], results: [] },
  { name: "rectTranslate", params: ["i32", "i32", "i32"], results: [] },
  { name: "rectGrow", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "rectContainsXY", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "rectContainsPt", params: ["i32", "i32"], results: ["i32"] },
  { name: "rectContainsRect", params: ["i32", "i32"], results: ["i32"] },
  { name: "rectIntersects", params: ["i32", "i32"], results: ["i32"] },
  { name: "rectUnion", params: ["i32", "i32"], results: [] },
  { name: "rectIntersection", params: ["i32", "i32"], results: [] },
  { name: "rectAddPt", params: ["i32", "i32"], results: [] },
  { name: "rectAddRect", params: ["i32", "i32"], results: [] },
  { name: "rectIsEmpty", params: ["i32"], results: ["i32"] },
  { name: "rectGetX", params: ["i32"], results: ["f64"] },
  { name: "rectGetY", params: ["i32"], results: ["f64"] },
  { name: "rectGetWidthD", params: ["i32"], results: ["f64"] },
  { name: "rectGetHeightD", params: ["i32"], results: ["f64"] },
  { name: "rectGetMinX", params: ["i32"], results: ["f64"] },
  { name: "rectGetMinY", params: ["i32"], results: ["f64"] },
  { name: "rectGetMaxX", params: ["i32"], results: ["f64"] },
  { name: "rectGetMaxY", params: ["i32"], results: ["f64"] },
  { name: "rectGetCenterX", params: ["i32"], results: ["f64"] },
  { name: "rectGetCenterY", params: ["i32"], results: ["f64"] },
  { name: "rectOutOfBounds", params: ["i32", "i32"], results: ["i32"] },
  { name: "insetsInit4", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "insetsInit0", params: ["i32"], results: [] },
  { name: "insetsToString", params: ["i32"], results: ["i32"] },
  { name: "insetsClone", params: ["i32"], results: ["i32"] },
  { name: "compGetInsets", params: ["i32"], results: ["i32"] },
  { name: "iconGetWidth", params: ["i32"], results: ["i32"] },
  { name: "iconGetHeight", params: ["i32"], results: ["i32"] },
  { name: "iconPaint", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "bufImgInitCM", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "bufImgGetWidthObs", params: ["i32", "i32"], results: ["i32"] },
  { name: "bufImgGetHeightObs", params: ["i32", "i32"], results: ["i32"] },
  { name: "bufImgGetSource", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetPropNames", params: ["i32"], results: ["i32"] },
  { name: "bufImgGetProp", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "bufImgIsAlphaPremult", params: ["i32"], results: ["i32"] },
  { name: "bufImgScale", params: ["i32", "i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "bufImgPrepare", params: ["i32", "i32"], results: ["i32"] },
  { name: "bufImgGetDataRect", params: ["i32", "i32"], results: ["i32"] },
  { name: "compRequestFocusW", params: ["i32"], results: ["i32"] },
  { name: "compSetFocusable", params: ["i32", "i32"], results: [] },
  { name: "compSetFont", params: ["i32", "i32"], results: [] },
  { name: "compRepaintJ", params: ["i32", "i64"], results: [] },
  { name: "compRepaintJArgs", params: ["i32", "i64", "i32", "i32", "i32", "i32"], results: [] },
  { name: "gfxDrawStringF", params: ["i32", "i32", "f32", "f32"], results: [] },
  { name: "gfxDrawPolygonObj", params: ["i32", "i32"], results: [] },
  { name: "gfxFillPolygonObj", params: ["i32", "i32"], results: [] },
  { name: "gfxDrawRenderedImageObs", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "gfxRotate", params: ["i32", "f64"], results: [] },
  { name: "gfxRotateXY", params: ["i32", "f64", "f64", "f64"], results: [] },
  { name: "gfxScale", params: ["i32", "f64", "f64"], results: [] },
  { name: "gfxShear", params: ["i32", "f64", "f64"], results: [] },
  { name: "gfxTransform", params: ["i32", "i32"], results: [] },
  { name: "gfxSetComposite", params: ["i32", "i32"], results: [] },
  { name: "gfxSetPaint", params: ["i32", "i32"], results: [] },
  { name: "gfxFillShape", params: ["i32", "i32"], results: [] },
  { name: "gfxDrawShape", params: ["i32", "i32"], results: [] },
  { name: "optPaneInit", params: ["i32"], results: [] },
  { name: "optPaneInitMsg", params: ["i32", "i32"], results: [] },
  { name: "optPaneInitMsgType", params: ["i32", "i32", "i32"], results: [] },
  { name: "optPaneInitMsgTypeT", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "optPaneInitFull", params: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "optPaneShowMsg4", params: ["i32", "i32", "i32", "i32"], results: [] },
  { name: "optPaneShowInput4", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "lafInfoGetName", params: ["i32"], results: ["i32"] },
  { name: "lafInfoGetClassName", params: ["i32"], results: ["i32"] },
  { name: "blAdd", params: ["i32", "i32", "i32"], results: [] },
  { name: "blMinSize", params: ["i32", "i32"], results: ["i32"] },
  { name: "blPrefSize", params: ["i32", "i32"], results: ["i32"] },
  { name: "chooserInitView", params: ["i32", "i32"], results: [] },
  { name: "chooserGetFileView", params: ["i32"], results: ["i32"] },
  { name: "chooserGetUI", params: ["i32"], results: ["i32"] },
  { name: "chooserGetUIClassID", params: ["i32"], results: ["i32"] },
  { name: "chooserGetAcceptAll", params: ["i32"], results: ["i32"] },
  { name: "swingValueOfBool", params: ["i32"], results: ["i32"] },
  { name: "swingConvertPointXY", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "swingIdentityPoint1st", params: ["i32", "i32"], results: ["i32"] },
  { name: "swingIdentityPoint2nd", params: ["i32", "i32"], results: ["i32"] },
  { name: "swingGetWindowAncestor", params: ["i32"], results: ["i32"] },
  { name: "colorInitRGBA", params: ["i32", "i32", "i32", "i32", "i32"], results: [] },
  { name: "colorInitHSB4", params: ["i32", "f32", "f32", "f32", "i32"], results: [] },
  { name: "colorInitHex", params: ["i32", "i32", "i32"], results: [] },
  { name: "colorHSBtoRGB", params: ["f32", "f32", "f32"], results: ["i32"] },
  { name: "colorRGBtoHSB", params: ["i32", "i32", "i32", "i32"], results: ["i32"] },
  { name: "colorGetColorSpace", params: ["i32"], results: ["i32"] },
  { name: "colorGetComponents", params: ["i32", "i32"], results: ["i32"] },
  { name: "colorGetRGBComponents", params: ["i32"], results: ["i32"] },
  { name: "colorGetRGBColorComponents", params: ["i32", "i32"], results: ["i32"] },
  { name: "colorGetRGBColorComponentsCS", params: ["i32", "i32", "i32"], results: ["i32"] },
  { name: "colorGetTransparency", params: ["i32"], results: ["i32"] },
  { name: "rectInitDim", params: ["i32", "i32"], results: [] },
  { name: "rectSetRectD", params: ["i32", "f64", "f64", "f64", "f64"], results: [] },
  { name: "rectSetRectR2D", params: ["i32", "i32"], results: [] },
  { name: "rectContainsDD", params: ["i32", "f64", "f64"], results: ["i32"] },
  { name: "oosWriteArr", params: ["i32", "i32"], results: [] },
  { name: "oosWriteChars", params: ["i32", "i32"], results: [] },
  { name: "oosWriteBytesStr", params: ["i32", "i32"], results: [] },
  { name: "oisReadUnsignedByte", params: ["i32"], results: ["i32"] },
  { name: "oisReadUnsignedShort", params: ["i32"], results: ["i32"] },
  { name: "oisReadArr", params: ["i32", "i32"], results: ["i32"] },
  { name: "oisReadFully", params: ["i32", "i32"], results: [] },
  { name: "oisReadFully3", params: ["i32", "i32", "i32"], results: [] },
  { name: "affineInit", params: ["i32"], results: [] },
  { name: "affineInit6D", params: ["i32", "f64", "f64", "f64", "f64", "f64", "f64"], results: [] },
  { name: "affineInit4F", params: ["i32", "f32", "f32", "f32", "f32"], results: [] },
  { name: "affineInit2D", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineInit2F", params: ["i32", "f32", "f32"], results: [] },
  { name: "affineSetIdentity", params: ["i32"], results: [] },
  { name: "affineSetToScale", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineSetToScaleF", params: ["i32", "f32", "f32"], results: [] },
  { name: "affineSetToTranslation", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineSetToTranslationF", params: ["i32", "f32", "f32"], results: [] },
  { name: "affineSetToRotation", params: ["i32", "f64"], results: [] },
  { name: "affineSetToRotationXY", params: ["i32", "f64", "f64", "f64"], results: [] },
  { name: "affineSetToShear", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineRotate", params: ["i32", "f64"], results: [] },
  { name: "affineRotateXY", params: ["i32", "f64", "f64", "f64"], results: [] },
  { name: "affineScale", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineShear", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineTranslate", params: ["i32", "f64", "f64"], results: [] },
  { name: "affineTranslateF", params: ["i32", "f32", "f32"], results: [] },
  { name: "affineConcatenate", params: ["i32", "i32"], results: [] },
  { name: "affinePremultiply", params: ["i32", "i32"], results: [] },
  { name: "affineCreateConcatenation", params: ["i32", "i32"], results: ["i32"] },
  { name: "affineInverse", params: ["i32"], results: ["i32"] },
  { name: "affineCreateInverse", params: ["i32"], results: ["i32"] },
  { name: "affineDeterminant", params: ["i32"], results: ["f64"] },
  { name: "affineGetScaleX", params: ["i32"], results: ["f64"] },
  { name: "affineGetScaleY", params: ["i32"], results: ["f64"] },
  { name: "affineGetShearX", params: ["i32"], results: ["f64"] },
  { name: "affineGetShearY", params: ["i32"], results: ["f64"] },
  { name: "affineGetTranslateX", params: ["i32"], results: ["f64"] },
  { name: "affineGetTranslateY", params: ["i32"], results: ["f64"] },
  { name: "affineCreateTranslationD", params: ["f64", "f64"], results: ["i32"] },
  { name: "affineCreateTranslationF", params: ["f32", "f32"], results: ["i32"] },
  { name: "affineCreateRotationD", params: ["f64"], results: ["i32"] },
  { name: "affineCreateRotationXY", params: ["f64", "f64", "f64"], results: ["i32"] },
  { name: "affineCreateScale", params: ["f64", "f64"], results: ["i32"] },
  { name: "affineCreateShear", params: ["f64", "f64"], results: ["i32"] },
  { name: "affineClone", params: ["i32"], results: ["i32"] },
  { name: "affineToString", params: ["i32"], results: ["i32"] },
  { name: "affineIsIdentity", params: ["i32"], results: ["i32"] },
];

const HOST_INDEX = new Map(HOST_IMPORTS.map((h, i) => [h.name, i]));
export function hostImportIndex(name: string): number {
  const i = HOST_INDEX.get(name);
  if (i === undefined) throw new Error(`Unknown host import ${name}`);
  return i;
}

// ---------------------------------------------------------------------------
// Method keys, resolution

export function methodKey(owner: string, name: string, descriptor: string) {
  return `${owner}#${name}${descriptor}`;
}

export interface MethodEntry {
  owner: string;
  method: ClassMethod;
  key: string;
}

function findMethodIn(cf: ClassFile, name: string, descriptor: string): ClassMethod | null {
  return cf.methods.find((m) => m.name === name && m.descriptor === descriptor) ?? null;
}

export interface TranslatorContext {
  classes: Map<string, ClassFile>;
  classIds: Map<string, number>;
  referencedClasses: Set<string>;
  knownInterfaces: Set<string>;
  layouts: Map<string, ClassLayout>;
}

export interface FieldLayout { offset: number; type: JvmType; name: string; descriptor: string }
export interface ClassLayout {
  name: string;
  instanceSize: number;
  fields: Map<string, FieldLayout>; // key name:desc
  staticBase: number;
  staticSize: number;
  statics: Map<string, FieldLayout>;
}

function fieldSizeAlign(t: JvmType): { size: number; align: number } {
  if (t.kind === "long" || t.kind === "double") return { size: 8, align: 8 };
  return { size: 4, align: 4 };
}
export function alignUp(v: number, a: number) { return Math.ceil(v / a) * a; }

export function buildContext(classes: Map<string, ClassFile>): TranslatorContext {
  const referencedClasses = new Set<string>();
  const knownInterfaces = new Set<string>(["java/lang/CharSequence", "java/lang/Comparable", "java/io/Serializable"]);
  for (const cf of classes.values()) {
    for (const i of cf.interfaces) knownInterfaces.add(i);
    referencedClasses.add(cf.thisClass);
    if (cf.superClass) referencedClasses.add(cf.superClass);
  }
  return { classes, classIds: computeClassIds(classes, referencedClasses), referencedClasses, knownInterfaces, layouts: new Map() };
}

function computeClassIds(classes: Map<string, ClassFile>, extra: Set<string>): Map<string, number> {
  const ids = new Map<string, number>();
  for (const [name, id] of Object.entries(PSEUDO_CLASS_OF)) ids.set(name, id);
  for (const [name, id] of Object.entries(PSEUDO_AUX_CLASSES)) if (!ids.has(name)) ids.set(name, id);
  const jarNames = [...classes.keys()].sort();
  let next = 100;
  for (const n of jarNames) if (!ids.has(n)) ids.set(n, next++);
  const rest = [...extra].filter((n) => !ids.has(n) && !n.startsWith("[")).sort();
  for (const n of rest) if (!ids.has(n)) ids.set(n, next++);
  return ids;
}

/** Assign ids to any additionally referenced class names (deterministic order). */
export function finalizeClassIds(ctx: TranslatorContext) {
  const extra = [...ctx.referencedClasses].filter((n) => !ctx.classIds.has(n) && !n.startsWith("[")).sort();
  let next = Math.max(100, ...ctx.classIds.values()) + 1;
  // ensure above all existing jar ids
  next = Math.max(next, 100 + ctx.classes.size + Object.keys(PSEUDO_CLASS_OF).length);
  for (const n of extra) ctx.classIds.set(n, next++);
}

export function classIdOf(ctx: TranslatorContext, name: string): number {
  let id = ctx.classIds.get(name);
  if (id === undefined) {
    id = Math.max(1000, ...ctx.classIds.values()) + 1;
    ctx.classIds.set(name, id);
    ctx.referencedClasses.add(name);
  }
  return id;
}

function superChain(ctx: TranslatorContext, name: string): string[] {
  const chain: string[] = [];
  let cur: string | null = name;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    chain.push(cur);
    const cf = ctx.classes.get(cur);
    if (cf) cur = cf.superClass;
    else cur = (PSEUDO_SUPER[cur] ?? [])[0] ?? null;
    if (cur === "java/lang/Object") { chain.push(cur); break; }
  }
  if (chain[chain.length - 1] !== "java/lang/Object") chain.push("java/lang/Object");
  return chain;
}

function allInterfacesOf(ctx: TranslatorContext, name: string): Set<string> {
  const out = new Set<string>();
  for (const c of superChain(ctx, name)) {
    const cf = ctx.classes.get(c);
    if (cf) for (const i of cf.interfaces) out.add(i);
    for (const i of PSEUDO_INTERFACES[c] ?? []) out.add(i);
  }
  // transitive: interfaces of interfaces (rare; one level via known classes)
  for (const i of [...out]) {
    const cf = ctx.classes.get(i);
    if (cf) for (const j of cf.interfaces) out.add(j);
  }
  return out;
}

export function isAssignableTo(ctx: TranslatorContext, actual: string, target: string): boolean {
  if (target.startsWith("[")) return actual.startsWith("[");
  if (actual.startsWith("[")) return target === "java/lang/Object" || target === "java/lang/Cloneable" || target === "java/io/Serializable";
  if (actual === target) return true;
  if (superChain(ctx, actual).includes(target)) return true;
  if (allInterfacesOf(ctx, actual).has(target)) return true;
  return false;
}

export function resolveMethodFrom(ctx: TranslatorContext, startClass: string, name: string, descriptor: string): MethodEntry | null {
  for (const c of superChain(ctx, startClass)) {
    const cf = ctx.classes.get(c);
    if (!cf) continue;
    const m = findMethodIn(cf, name, descriptor);
    if (m) return { owner: c, method: m, key: methodKey(c, name, descriptor) };
  }
  return null;
}

/** Heap fields for hosted value classes (java.awt geometry types). These
 *  objects live in the WASM heap like ordinary instances; the host reads
 *  and writes the same offsets, so `point.x` in Java bytecode and the
 *  host's arithmetic agree by construction. */
const PSEUDO_FIELDS: Record<string, { name: string; descriptor: string }[]> = {
  "java/awt/Point": [
    { name: "x", descriptor: "I" },
    { name: "y", descriptor: "I" },
  ],
  "java/awt/Dimension": [
    { name: "width", descriptor: "I" },
    { name: "height", descriptor: "I" },
  ],
  "java/awt/PointerInfo": [
    { name: "location", descriptor: "Ljava/awt/Point;" },
    { name: "deviceNumber", descriptor: "I" },
  ],
  "java/awt/Color": [
    { name: "value", descriptor: "I" },
  ],
  "java/awt/BorderLayout": [
    { name: "hgap", descriptor: "I" },
    { name: "vgap", descriptor: "I" },
  ],
  "java/awt/Insets": [
    { name: "top", descriptor: "I" },
    { name: "left", descriptor: "I" },
    { name: "bottom", descriptor: "I" },
    { name: "right", descriptor: "I" },
  ],
  "java/awt/Rectangle": [
    { name: "x", descriptor: "I" },
    { name: "y", descriptor: "I" },
    { name: "width", descriptor: "I" },
    { name: "height", descriptor: "I" },
  ],
  "java/awt/geom/AffineTransform": [
    { name: "m00", descriptor: "D" },
    { name: "m01", descriptor: "D" },
    { name: "m02", descriptor: "D" },
    { name: "m10", descriptor: "D" },
    { name: "m11", descriptor: "D" },
    { name: "m12", descriptor: "D" },
  ],
};

export function getLayout(ctx: TranslatorContext, className: string): ClassLayout {
  const cached = ctx.layouts.get(className);
  if (cached) return cached;
  const cf = ctx.classes.get(className);
  const layout: ClassLayout = {
    name: className, instanceSize: 16, fields: new Map(), staticBase: 0, staticSize: 0, statics: new Map(),
  };
  ctx.layouts.set(className, layout); // early set to break cycles
  if (!cf) {
    layout.instanceSize = PSEUDO_SIZE[className] ?? 16;
    const pfields = PSEUDO_FIELDS[className];
    if (pfields) {
      let off = 8;
      for (const f of pfields) {
        const t = parseFieldDescriptor(f.descriptor);
        const { size, align } = fieldSizeAlign(t);
        off = alignUp(off, align);
        layout.fields.set(`${f.name}:${f.descriptor}`, { offset: off, type: t, name: f.name, descriptor: f.descriptor });
        off += size;
      }
      layout.instanceSize = alignUp(off, 8);
    }
    return layout;
  }
  // instance fields: superclass fields first
  let offset = 8;
  const chain = [...superChain(ctx, className)].reverse();
  for (const cname of chain) {
    const ccf = ctx.classes.get(cname);
    if (!ccf) continue;
    for (const f of ccf.fields) {
      if ((f.access & ACC_STATIC) !== 0) continue;
      const key = `${f.name}:${f.descriptor}`;
      if (layout.fields.has(key)) continue;
      const t = parseFieldDescriptor(f.descriptor);
      const { size, align } = fieldSizeAlign(t);
      offset = alignUp(offset, align);
      layout.fields.set(key, { offset, type: t, name: f.name, descriptor: f.descriptor });
      offset += size;
    }
  }
  layout.instanceSize = alignUp(offset, 8);
  // statics (own class only; accessed via declaring class layout)
  let soff = 0;
  for (const f of cf.fields) {
    if ((f.access & ACC_STATIC) === 0) continue;
    const key = `${f.name}:${f.descriptor}`;
    const t = parseFieldDescriptor(f.descriptor);
    const { size, align } = fieldSizeAlign(t);
    soff = alignUp(soff, align);
    layout.statics.set(key, { offset: soff, type: t, name: f.name, descriptor: f.descriptor });
    soff += size;
  }
  layout.staticSize = alignUp(soff, 8);
  return layout;
}

export function findField(ctx: TranslatorContext, owner: string, name: string, descriptor: string, isStatic: boolean) {
  for (const c of superChain(ctx, owner)) {
    const layout = getLayout(ctx, c);
    const map = isStatic ? layout.statics : layout.fields;
    const hit = map.get(`${name}:${descriptor}`);
    if (hit) return { layout, field: hit, declaring: c };
  }
  // pseudo classes: boxed values live at +8
  if (!isStatic && (PSEUDO_CLASS_OF[owner] ?? 0) >= 4 && (PSEUDO_CLASS_OF[owner] ?? 0) <= 14) {
    const t = parseFieldDescriptor(descriptor);
    return { layout: getLayout(ctx, owner), field: { offset: 8, type: t, name, descriptor }, declaring: owner };
  }
  // best-effort: fields on absent classes get scratch slots in the layout so
  // conversion can proceed; values are plain zero-initialized memory.
  if (bestEffortMode && !ctx.classes.has(owner)) {
    const layout = getLayout(ctx, owner);
    const map = isStatic ? layout.statics : layout.fields;
    const t = parseFieldDescriptor(descriptor);
    const { size, align } = fieldSizeAlign(t);
    let off: number;
    if (isStatic) { off = alignUp(layout.staticSize, align); layout.staticSize = off + size; }
    else { off = alignUp(layout.instanceSize, align); layout.instanceSize = off + size; }
    const field = { offset: off, type: t, name, descriptor };
    map.set(`${name}:${descriptor}`, field);
    warnSink?.push(`best-effort: scratch slot for absent field ${owner}.${name}:${descriptor} at offset ${off}`);
    return { layout, field, declaring: owner };
  }
  return null;
}


/** Recipe string of a StringConcatFactory bootstrap: the first String
 *  constant among the bootstrap arguments (javac emits it as args[0]; the
 *  JVM supplies the call-site MethodType itself during bootstrap). */
export function concatRecipeOf(cf: ClassFile, boot: { args: number[] }): string {
  for (const a of boot.args) {
    const e = cf.cp[a];
    if (e && e.tag === 8) return cpStringValue(cf, a);
  }
  throw new Error("StringConcatFactory bootstrap has no recipe string argument");
}

// ---------------------------------------------------------------------------
// Stack-height simulation

interface InsEffect { pops: number; pushes: number }

function callPopsPushes(desc: string, includeReceiver: boolean): { pops: number; pushes: number; md: MethodDescriptor } {
  const md = parseMethodDescriptor(desc);
  const pops = md.params.length + (includeReceiver ? 1 : 0);
  const pushes = md.returns.kind === "void" ? 0 : 1;
  return { pops, pushes, md };
}

function stackEffect(cf: ClassFile, ins: Instruction): InsEffect | { error: string } {
  const op = ins.opcode;
  const b = ins.operands;
  switch (ins.name) {
    case "nop": return { pops: 0, pushes: 0 };
    case "aconst_null": case "iconst_m1": case "iconst_0": case "iconst_1": case "iconst_2":
    case "iconst_3": case "iconst_4": case "iconst_5": case "lconst_0": case "lconst_1":
    case "fconst_0": case "fconst_1": case "fconst_2": case "dconst_0": case "dconst_1":
    case "bipush": case "sipush": case "ldc": case "ldc_w": case "ldc2_w":
    case "getstatic": return { pops: 0, pushes: 1 };
    case "iload": case "lload": case "fload": case "dload": case "aload":
    case "iload_0": case "iload_1": case "iload_2": case "iload_3":
    case "lload_0": case "lload_1": case "lload_2": case "lload_3":
    case "fload_0": case "fload_1": case "fload_2": case "fload_3":
    case "dload_0": case "dload_1": case "dload_2": case "dload_3":
    case "aload_0": case "aload_1": case "aload_2": case "aload_3":
    case "new": case "newarray": case "anewarray": return { pops: ins.name === "anewarray" || ins.name === "newarray" ? 1 : 0, pushes: 1 };
    case "iaload": case "laload": case "faload": case "daload": case "aaload":
    case "baload": case "caload": case "saload": return { pops: 2, pushes: 1 };
    case "iastore": case "lastore": case "fastore": case "dastore": case "aastore":
    case "bastore": case "castore": case "sastore": return { pops: 3, pushes: 0 };
    case "istore": case "lstore": case "fstore": case "dstore": case "astore":
    case "istore_0": case "istore_1": case "istore_2": case "istore_3":
    case "lstore_0": case "lstore_1": case "lstore_2": case "lstore_3":
    case "fstore_0": case "fstore_1": case "fstore_2": case "fstore_3":
    case "dstore_0": case "dstore_1": case "dstore_2": case "dstore_3":
    case "astore_0": case "astore_1": case "astore_2": case "astore_3":
    case "pop": case "putstatic": return { pops: 1, pushes: 0 };
    case "pop2": return { pops: 2, pushes: 0 };
    case "dup": case "dup_x1": case "dup_x2": return { pops: 0, pushes: 1 };
    case "dup2": case "dup2_x1": case "dup2_x2": return { pops: 0, pushes: 2 };
    case "swap": case "iinc": return { pops: 0, pushes: 0 };
    case "iadd": case "isub": case "imul": case "idiv": case "irem":
    case "ladd": case "lsub": case "lmul": case "ldiv": case "lrem":
    case "fadd": case "fsub": case "fmul": case "fdiv": case "frem":
    case "dadd": case "dsub": case "dmul": case "ddiv": case "drem":
    case "ishl": case "lshl": case "ishr": case "lshr": case "iushr": case "lushr":
    case "iand": case "land": case "ior": case "lor": case "ixor": case "lxor":
    case "lcmp": case "fcmpl": case "fcmpg": case "dcmpl": case "dcmpg":
      return { pops: 2, pushes: 1 };
    case "if_icmpeq": case "if_icmpne": case "if_icmplt": case "if_icmpge": case "if_icmpgt": case "if_icmple":
    case "if_acmpeq": case "if_acmpne":
      return { pops: 2, pushes: 0 };
    case "ineg": case "lneg": case "fneg": case "dneg":
    case "i2l": case "i2f": case "i2d": case "l2i": case "l2f": case "l2d":
    case "f2i": case "f2l": case "f2d": case "d2i": case "d2l": case "d2f":
    case "i2b": case "i2c": case "i2s":
      return { pops: 1, pushes: 1 };
    case "ifeq": case "ifne": case "iflt": case "ifge": case "ifgt": case "ifle":
    case "ifnull": case "ifnonnull": case "arraylength": case "instanceof":
    case "checkcast": case "putfield2marker-never":
      return { pops: 1, pushes: ins.name === "checkcast" ? 1 : (ins.name === "arraylength" || ins.name === "instanceof" ? 1 : 0) };
    case "putfield": return { pops: 2, pushes: 0 };
    case "getfield": return { pops: 1, pushes: 1 };
    case "invokevirtual": case "invokespecial": case "invokeinterface": {
      const idx = u2At(b, 0); const ref = cpRef(cf, idx);
      return callPopsPushes(ref.descriptor, true);
    }
    case "invokestatic": {
      const idx = u2At(b, 0); const ref = cpRef(cf, idx);
      return callPopsPushes(ref.descriptor, false);
    }
    case "invokedynamic": {
      const idx = u2At(b, 0);
      const e = cf.cp[idx];
      if (!e || e.tag !== 18) return { error: `Bad invokedynamic CP index ${idx}` };
      const nat = cpNat(cf, e.natIndex);
      const r = callPopsPushes(nat.descriptor, false);
      return r;
    }
    case "multianewarray": {
      const dims = b[2];
      return { pops: dims, pushes: 1 };
    }
    case "athrow": case "ireturn": case "lreturn": case "freturn": case "dreturn": case "areturn":
      return { pops: ins.name === "athrow" ? 1 : 1, pushes: 0 };
    case "return": case "goto": case "goto_w": case "tableswitch": case "lookupswitch":
      return { pops: ins.name === "tableswitch" || ins.name === "lookupswitch" ? 1 : 0, pushes: 0 };
    case "monitorenter": case "monitorexit": return { pops: 1, pushes: 0 };
    case "jsr": case "jsr_w": return { pops: 0, pushes: 1 };
    case "ret": return { pops: 0, pushes: 0 };
    case "wide": return { pops: 0, pushes: 0 };
    default:
      void op;
      return { error: `Unknown opcode ${ins.name} (0x${op.toString(16)})` };
  }
}

export function branchTarget(ins: Instruction): number | null {
  const b = ins.operands;
  switch (ins.name) {
    case "ifeq": case "ifne": case "iflt": case "ifge": case "ifgt": case "ifle":
    case "if_icmpeq": case "if_icmpne": case "if_icmplt": case "if_icmpge": case "if_icmpgt": case "if_icmple":
    case "if_acmpeq": case "if_acmpne": case "goto": case "ifnull": case "ifnonnull": case "jsr":
      return ins.offset + i2At(b, 0);
    case "goto_w": case "jsr_w":
      return ins.offset + i4At(b, 0);
    default: return null;
  }
}

export function switchTargets(ins: Instruction): number[] {
  const b = ins.operands;
  const pad = (4 - ((ins.offset + 1) % 4)) % 4;
  const at = (i: number) => i4At(b, i);
  const base = pad;
  const def = ins.offset + at(base);
  const out = [def];
  if (ins.name === "tableswitch") {
    const low = at(base + 4);
    const high = at(base + 8);
    for (let v = low; v <= high; v++) out.push(ins.offset + at(base + 12 + (v - low) * 4));
  } else {
    const n = at(base + 4);
    for (let i = 0; i < n; i++) out.push(ins.offset + at(base + 12 + i * 8));
  }
  return out;
}

export interface HeightInfo {
  heightIn: Map<number, number>;
  maxHeight: number;
  error: string | null;
}

export function simulateHeights(method: ClassMethod, cf: ClassFile): HeightInfo {
  const heightIn = new Map<number, number>();
  const byOffset = new Map(method.instructions.map((i) => [i.offset, i]));
  if (method.instructions.length === 0) return { heightIn, maxHeight: 0, error: "Method has no code" };
  const worklist: number[] = [0];
  heightIn.set(0, 0);
  // Exception handlers start with the thrown object on the operand stack.
  for (const ex of method.exceptions) {
    if (!heightIn.has(ex.handlerPc)) { heightIn.set(ex.handlerPc, 1); worklist.push(ex.handlerPc); }
  }
  let maxHeight = 0;
  let guard = 0;
  while (worklist.length) {
    if (++guard > 1_000_000) return { heightIn, maxHeight, error: "Stack simulation did not converge" };
    const offset = worklist.pop()!;
    const ins = byOffset.get(offset);
    if (!ins) return { heightIn, maxHeight, error: `Branch target ${offset} is not an instruction boundary` };
    const h = heightIn.get(offset)!;
    // wide handling: effect depends on sub-opcode
    let eff: InsEffect | { error: string };
    if (ins.name === "wide") {
      const sub = ins.operands[0];
      if (sub === 0x84) eff = { pops: 0, pushes: 0 }; // iinc
      else if (sub >= 0x15 && sub <= 0x19) eff = { pops: 0, pushes: 1 }; // load
      else if (sub >= 0x36 && sub <= 0x3a) eff = { pops: 1, pushes: 0 }; // store
      else eff = { error: `Unsupported wide sub-opcode 0x${sub.toString(16)}` };
    } else {
      eff = stackEffect(cf, ins);
    }
    if ("error" in eff) return { heightIn, maxHeight, error: eff.error };
    if (h < eff.pops) return { heightIn, maxHeight, error: `Operand stack underflow at ${ins.name} (offset ${offset})` };
    const hOut = h - eff.pops + eff.pushes;
    maxHeight = Math.max(maxHeight, h, hOut);
    const succs = successors(ins, byOffset);
    for (const s of succs) {
      const prev = heightIn.get(s);
      if (prev === undefined) { heightIn.set(s, hOut); worklist.push(s); }
      else if (prev !== hOut) {
        return { heightIn, maxHeight, error: `Inconsistent operand-stack height at offset ${s} (${prev} vs ${hOut})` };
      }
    }
  }
  if (heightIn.size !== byOffset.size) {
    // unreachable instructions exist; that's legal JVM but flag as error for translator subset
    const missing = [...byOffset.keys()].filter((o) => !heightIn.has(o));
    if (missing.length) return { heightIn, maxHeight, error: `Unreachable bytecode at offset(s) ${missing.slice(0, 5).join(", ")}` };
  }
  return { heightIn, maxHeight, error: null };
}

function successors(ins: Instruction, byOffset: Map<number, Instruction>): number[] {
  const fall = ins.offset + ins.length;
  const hasFall = byOffset.has(fall);
  switch (ins.name) {
    case "goto": case "goto_w": case "jsr_w": case "jsr": {
      const t = branchTarget(ins);
      return t === null ? [] : [t];
    }
    case "tableswitch": case "lookupswitch":
      return switchTargets(ins);
    case "ifeq": case "ifne": case "iflt": case "ifge": case "ifgt": case "ifle":
    case "if_icmpeq": case "if_icmpne": case "if_icmplt": case "if_icmpge": case "if_icmpgt": case "if_icmple":
    case "if_acmpeq": case "if_acmpne": case "ifnull": case "ifnonnull": {
      const t = branchTarget(ins)!;
      return hasFall ? [t, fall] : [t];
    }
    case "ireturn": case "lreturn": case "freturn": case "dreturn": case "areturn": case "return":
    case "athrow": case "ret":
      return [];
    default:
      return hasFall ? [fall] : [];
  }
}

// ---------------------------------------------------------------------------
// JDK call classification

export type CallPlan =
  | { type: "local"; entry: MethodEntry }
  | { type: "host"; importName: string }
  | { type: "inline"; id: string; importName?: string }
  | { type: "dispatch"; declaring: string; name: string; descriptor: string }
  | { type: "printlnObject"; stream: "out" | "err"; newline: boolean }
  | { type: "noop" }
  | { type: "stub"; message: string }
  | { type: "unsupported"; reason: string };

function parseDesc(desc: string) {
  return parseMethodDescriptor(desc);
}

/**
 * True for java/lang/Throwable and its (pseudo or jar-defined) subclasses.
 * Jar subclasses cannot be seen by this pure classifier, so the conventional
 * *Throwable / *Exception / *Error naming is used as a heuristic — it only
 * routes getMessage/toString/printStackTrace/fillInStackTrace, whose
 * implementations read just the class id and message word of the object.
 */
function isThrowableFamily(owner: string): boolean {
  if (owner === "java/lang/Throwable") return true;
  const supers = PSEUDO_SUPER[owner];
  if (supers && supers.includes("java/lang/Throwable")) return true;
  const simple = owner.slice(owner.lastIndexOf("/") + 1);
  return simple === "Throwable" || simple.endsWith("Exception") || simple.endsWith("Error");
}

// ---- best-effort (lenient) conversion state ---------------------------------
// Set by assessTranslation/translateToWasm from user options; the converter
// is single-threaded so module-level state is safe. In best-effort mode,
// unsupported calls become runtime stubs (UnsupportedOperationException with
// the call-site message) instead of refusing the whole conversion, and
// fields on absent classes get scratch slots. Every stub is recorded in
// CoverageResult.stubs — nothing is silently faked.
let bestEffortMode = false;
let stubSink: string[] | null = null;
let stubMsgSink: Set<string> | null = null;
let warnSink: string[] | null = null;
export function setBestEffort(on: boolean, stubs: string[] | null, msgs: Set<string> | null, warns: string[] | null): void {
  bestEffortMode = on; stubSink = stubs; stubMsgSink = msgs; warnSink = warns;
}
export function bestEffortActive(): boolean { return bestEffortMode; }
function unsupportedOrStub(owner: string, name: string, desc: string, reason: string): CallPlan {
  if (!bestEffortMode) return { type: "unsupported", reason };
  const message = `${name}${desc} is not supported in the browser runtime (best-effort conversion stub)`;
  stubSink?.push(`${owner}#${name}${desc}`);
  stubMsgSink?.add(message);
  return { type: "stub", message };
}

/** Whitelisted JDK static/instance calls that map to host imports or inline code. */
export function classifyExternalCall(owner: string, name: string, desc: string, kind: string): CallPlan {
  const key = `${owner}#${name}${desc}`;
  // println modifiers handled specially at call sites with PrintStream owner.
  const host = (n: string): CallPlan => ({ type: "host", importName: n });
  const inline = (id: string): CallPlan => ({ type: "inline", id });

  if (isThrowableFamily(owner)) {
    if (name === "getMessage" && desc === "()Ljava/lang/String;") return inline("excMessage");
    if (name === "toString" && desc === "()Ljava/lang/String;") return host("objToString");
    if (name === "printStackTrace" && desc === "()V") return host("objPrintStackTrace");
    if (name === "fillInStackTrace" && desc === "()Ljava/lang/Throwable;") return inline("identity");
  }

  switch (key) {
    // String instance methods (also reachable via dispatch fallback)
    case "java/lang/String#length()I": return inline("stringLength");
    case "java/lang/String#isEmpty()Z": return inline("stringIsEmpty");
    case "java/lang/String#charAt(I)C": return host("strCharAt");
    case "java/lang/String#equals(Ljava/lang/Object;)Z": return host("strEquals");
    case "java/lang/String#hashCode()I": return host("strHashCode");
    case "java/lang/String#concat(Ljava/lang/String;)Ljava/lang/String;": return host("strConcat");
    case "java/lang/String#contains(Ljava/lang/CharSequence;)Z": return host("strContains");
    case "java/lang/String#startsWith(Ljava/lang/String;)Z": return host("strStartsWith");
    case "java/lang/String#endsWith(Ljava/lang/String;)Z": return host("strEndsWith");
    case "java/lang/String#compareTo(Ljava/lang/String;)I": return host("strCompareTo");
    case "java/lang/String#compareTo(Ljava/lang/Object;)I": return host("strCompareTo");
    case "java/lang/String#indexOf(Ljava/lang/String;)I": return host("strIndexOf");
    case "java/lang/String#indexOf(Ljava/lang/String;I)I": return host("strIndexOfFrom");
    case "java/lang/String#indexOf(I)I": return host("strIndexOfChar");
    case "java/lang/String#substring(I)Ljava/lang/String;": return host("strSubstring");
    case "java/lang/String#substring(II)Ljava/lang/String;": return host("strSubstring2");
    case "java/lang/String#trim()Ljava/lang/String;": return host("strTrim");
    case "java/lang/String#toUpperCase()Ljava/lang/String;": return host("strUpper");
    case "java/lang/String#toLowerCase()Ljava/lang/String;": return host("strLower");
    case "java/lang/String#toString()Ljava/lang/String;": return inline("identity");
    case "java/lang/String#valueOf(Ljava/lang/Object;)Ljava/lang/String;": return host("objToString");
    case "java/lang/String#valueOf(Ljava/lang/String;)Ljava/lang/String;": return inline("identity");
    case "java/lang/String#valueOf(I)Ljava/lang/String;": return host("intToString");
    case "java/lang/String#valueOf(J)Ljava/lang/String;": return host("longToString");
    case "java/lang/String#valueOf(F)Ljava/lang/String;": return host("floatToString");
    case "java/lang/String#valueOf(D)Ljava/lang/String;": return host("doubleToString");
    case "java/lang/String#valueOf(Z)Ljava/lang/String;": return host("boolToString");
    case "java/lang/String#valueOf(C)Ljava/lang/String;": return host("charToString");
    case "java/lang/CharSequence#length()I": return inline("stringLengthOrSb");
    case "java/lang/CharSequence#charAt(I)C": return inline("charAtAny");
    case "java/lang/CharSequence#toString()Ljava/lang/String;": return inline("identity");
    // StringBuilder / StringBuffer
    case "java/lang/StringBuilder#append(Ljava/lang/String;)Ljava/lang/StringBuilder;": return host("sbAppendStr");
    case "java/lang/StringBuilder#append(Ljava/lang/CharSequence;)Ljava/lang/StringBuilder;": return host("sbAppendStr");
    case "java/lang/StringBuilder#append(C)Ljava/lang/StringBuilder;": return host("sbAppendChar");
    case "java/lang/StringBuilder#append(I)Ljava/lang/StringBuilder;": return host("sbAppendInt");
    case "java/lang/StringBuilder#append(J)Ljava/lang/StringBuilder;": return host("sbAppendLong");
    case "java/lang/StringBuilder#append(F)Ljava/lang/StringBuilder;": return host("sbAppendFloat");
    case "java/lang/StringBuilder#append(D)Ljava/lang/StringBuilder;": return host("sbAppendDouble");
    case "java/lang/StringBuilder#append(Z)Ljava/lang/StringBuilder;": return host("sbAppendBool");
    case "java/lang/StringBuilder#append(Ljava/lang/Object;)Ljava/lang/StringBuilder;": return inline("sbAppendObject");
    case "java/lang/StringBuilder#toString()Ljava/lang/String;": return host("sbToString");
    case "java/lang/StringBuilder#length()I": return inline("sbLength");
    case "java/lang/StringBuilder#charAt(I)C": return host("sbCharAt");
    case "java/lang/StringBuffer#append(Ljava/lang/String;)Ljava/lang/StringBuffer;": return host("sbAppendStr");
    case "java/lang/StringBuffer#append(I)Ljava/lang/StringBuffer;": return host("sbAppendInt");
    case "java/lang/StringBuffer#append(J)Ljava/lang/StringBuffer;": return host("sbAppendLong");
    case "java/lang/StringBuffer#append(C)Ljava/lang/StringBuffer;": return host("sbAppendChar");
    case "java/lang/StringBuffer#append(Z)Ljava/lang/StringBuffer;": return host("sbAppendBool");
    case "java/lang/StringBuffer#append(D)Ljava/lang/StringBuffer;": return host("sbAppendDouble");
    case "java/lang/StringBuffer#append(F)Ljava/lang/StringBuffer;": return host("sbAppendFloat");
    case "java/lang/StringBuffer#toString()Ljava/lang/String;": return host("sbToString");
    case "java/lang/StringBuffer#length()I": return inline("sbLength");
    // Math
    case "java/lang/Math#max(II)I": return inline("mathMaxI");
    case "java/lang/Math#min(II)I": return inline("mathMinI");
    case "java/lang/Math#max(JJ)J": return inline("mathMaxJ");
    case "java/lang/Math#min(JJ)J": return inline("mathMinJ");
    case "java/lang/Math#max(FF)F": return host("mathMaxF");
    case "java/lang/Math#min(FF)F": return host("mathMinF");
    case "java/lang/Math#max(DD)D": return host("mathMaxD");
    case "java/lang/Math#min(DD)D": return host("mathMinD");
    case "java/lang/Math#abs(I)I": return inline("mathAbsI");
    case "java/lang/Math#abs(J)J": return inline("mathAbsJ");
    case "java/lang/Math#abs(F)F": return inline("mathAbsF");
    case "java/lang/Math#abs(D)D": return inline("mathAbsD");
    case "java/lang/Math#sqrt(D)D": return inline("mathSqrtD");
    case "java/lang/Math#floor(D)D": return inline("mathFloorD");
    case "java/lang/Math#ceil(D)D": return inline("mathCeilD");
    case "java/lang/Math#pow(DD)D": return host("mathPow");
    case "java/lang/Math#round(F)I": return inline("mathRoundF");
    case "java/lang/Math#round(D)J": return inline("mathRoundD");
    // Boxing / parsing
    case "java/lang/Integer#valueOf(I)Ljava/lang/Integer;": return host("boxInt");
    case "java/lang/Long#valueOf(J)Ljava/lang/Long;": return host("boxLong");
    case "java/lang/Float#valueOf(F)Ljava/lang/Float;": return host("boxFloat");
    case "java/lang/Double#valueOf(D)Ljava/lang/Double;": return host("boxDouble");
    case "java/lang/Boolean#valueOf(Z)Ljava/lang/Boolean;": return host("boxBool");
    case "java/lang/Character#valueOf(C)Ljava/lang/Character;": return host("boxChar");
    case "java/lang/Integer#intValue()I": return inline("unboxI32");
    case "java/lang/Long#longValue()J": return inline("unboxI64");
    case "java/lang/Float#floatValue()F": return inline("unboxF32");
    case "java/lang/Double#doubleValue()D": return inline("unboxF64");
    case "java/lang/Boolean#booleanValue()Z": return inline("unboxI32");
    case "java/lang/Character#charValue()C": return inline("unboxI32");
    case "java/lang/Integer#toString(I)Ljava/lang/String;": return host("intToString");
    case "java/lang/Long#toString(J)Ljava/lang/String;": return host("longToString");
    case "java/lang/Double#toString(D)Ljava/lang/String;": return host("doubleToString");
    case "java/lang/Float#toString(F)Ljava/lang/String;": return host("floatToString");
    case "java/lang/Integer#parseInt(Ljava/lang/String;)I": return host("parseInt");
    case "java/lang/Long#parseLong(Ljava/lang/String;)J": return host("parseLong");
    case "java/lang/Double#parseDouble(Ljava/lang/String;)D": return host("parseDouble");
    // --- TeaVM-inspired classlib expansion ---
    case "java/lang/String#indexOf(II)I": return host("strIndexOfCharFrom");
    case "java/lang/String#lastIndexOf(Ljava/lang/String;)I": return host("strLastIndexOf");
    case "java/lang/String#lastIndexOf(Ljava/lang/String;I)I": return host("strLastIndexOfFrom");
    case "java/lang/String#lastIndexOf(I)I": return host("strLastIndexOfChar");
    case "java/lang/String#lastIndexOf(II)I": return host("strLastIndexOfCharFrom");
    case "java/lang/String#equalsIgnoreCase(Ljava/lang/String;)Z": return host("strEqualsIgnoreCase");
    case "java/lang/String#replace(CC)Ljava/lang/String;": return host("strReplaceChar");
    case "java/lang/String#replace(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/lang/String;": return host("strReplaceSeq");
    case "java/lang/String#repeat(I)Ljava/lang/String;": return host("strRepeat");
    case "java/lang/String#split(Ljava/lang/String;)[Ljava/lang/String;": return host("strSplit");
    case "java/lang/String#toCharArray()[C": return host("strToCharArray");
    case "java/lang/String#valueOf([C)Ljava/lang/String;": return host("strValueOfCharArray");
    case "java/lang/StringBuilder#reverse()Ljava/lang/StringBuilder;": return host("sbReverse");
    case "java/lang/StringBuffer#reverse()Ljava/lang/StringBuffer;": return host("sbReverse");
    case "java/lang/StringBuilder#delete(II)Ljava/lang/StringBuilder;": return host("sbDelete");
    case "java/lang/StringBuffer#delete(II)Ljava/lang/StringBuffer;": return host("sbDelete");
    case "java/lang/StringBuilder#insert(ILjava/lang/String;)Ljava/lang/StringBuilder;": return host("sbInsertStr");
    case "java/lang/StringBuffer#insert(ILjava/lang/String;)Ljava/lang/StringBuffer;": return host("sbInsertStr");
    case "java/lang/StringBuilder#append([C)Ljava/lang/StringBuilder;": return host("sbAppendCharArray");
    case "java/lang/StringBuffer#append([C)Ljava/lang/StringBuffer;": return host("sbAppendCharArray");
    case "java/lang/StringBuilder#append(Ljava/lang/StringBuffer;)Ljava/lang/StringBuilder;": return host("sbAppendSb");
    case "java/lang/StringBuffer#append(Ljava/lang/StringBuffer;)Ljava/lang/StringBuffer;": return host("sbAppendSb");
    case "java/lang/StringBuilder#substring(II)Ljava/lang/String;": return host("sbSubstring");
    case "java/lang/StringBuilder#substring(I)Ljava/lang/String;": return host("sbSubstringFrom");
    case "java/lang/StringBuffer#substring(II)Ljava/lang/String;": return host("sbSubstring");
    case "java/lang/StringBuffer#substring(I)Ljava/lang/String;": return host("sbSubstringFrom");
    case "java/lang/StringBuilder#setLength(I)V": return host("sbSetLength");
    case "java/lang/StringBuffer#setLength(I)V": return host("sbSetLength");
    case "java/lang/Math#sin(D)D": return host("mathSin");
    case "java/lang/Math#cos(D)D": return host("mathCos");
    case "java/lang/Math#tan(D)D": return host("mathTan");
    case "java/lang/Math#asin(D)D": return host("mathAsin");
    case "java/lang/Math#acos(D)D": return host("mathAcos");
    case "java/lang/Math#atan(D)D": return host("mathAtan");
    case "java/lang/Math#atan2(DD)D": return host("mathAtan2");
    case "java/lang/Math#sinh(D)D": return host("mathSinh");
    case "java/lang/Math#cosh(D)D": return host("mathCosh");
    case "java/lang/Math#tanh(D)D": return host("mathTanh");
    case "java/lang/Math#exp(D)D": return host("mathExp");
    case "java/lang/Math#log(D)D": return host("mathLog");
    case "java/lang/Math#log10(D)D": return host("mathLog10");
    case "java/lang/Math#expm1(D)D": return host("mathExpm1");
    case "java/lang/Math#log1p(D)D": return host("mathLog1p");
    case "java/lang/Math#hypot(DD)D": return host("mathHypot");
    case "java/lang/Math#cbrt(D)D": return host("mathCbrt");
    case "java/lang/Math#toRadians(D)D": return host("mathToRadians");
    case "java/lang/Math#toDegrees(D)D": return host("mathToDegrees");
    case "java/lang/Math#rint(D)D": return host("mathRint");
    case "java/lang/Math#floor(F)F": return host("mathFloorF");
    case "java/lang/Math#ceil(F)F": return host("mathCeilF");
    case "java/lang/Math#floorDiv(II)I": return host("mathFloorDivI");
    case "java/lang/Math#floorMod(II)I": return host("mathFloorModI");
    case "java/lang/Math#ceilDiv(II)I": return host("mathCeilDivI");
    case "java/lang/Math#ceilMod(II)I": return host("mathCeilModI");
    case "java/lang/Math#floorDiv(JJ)J": return host("mathFloorDivJ");
    case "java/lang/Math#floorMod(JJ)J": return host("mathFloorModJ");
    case "java/lang/Math#ceilDiv(JJ)J": return host("mathCeilDivJ");
    case "java/lang/Math#ceilMod(JJ)J": return host("mathCeilModJ");
    case "java/lang/Math#floorDiv(JI)J": return host("mathFloorDivJI");
    case "java/lang/Math#floorMod(JI)J": return host("mathFloorModJI");
    case "java/lang/Math#ceilDiv(JI)J": return host("mathCeilDivJI");
    case "java/lang/Math#ceilMod(JI)J": return host("mathCeilModJI");
    case "java/lang/Integer#toString(II)Ljava/lang/String;": return host("intToStringRadix");
    case "java/lang/Long#toString(JI)Ljava/lang/String;": return host("longToStringRadix");
    case "java/lang/Integer#parseInt(Ljava/lang/String;I)I": return host("parseIntRadix");
    case "java/lang/Long#parseLong(Ljava/lang/String;I)J": return host("parseLongRadix");
    case "java/lang/Integer#bitCount(I)I": return host("intBitCount");
    case "java/lang/Long#bitCount(J)I": return host("longBitCount");
    case "java/lang/Integer#signum(I)I": return host("intSignum");
    case "java/lang/Long#signum(J)I": return host("longSignum");
    case "java/lang/Integer#numberOfLeadingZeros(I)I": return host("intNumberOfLeadingZeros");
    case "java/lang/Integer#numberOfTrailingZeros(I)I": return host("intNumberOfTrailingZeros");
    case "java/lang/Long#numberOfLeadingZeros(J)I": return host("longNumberOfLeadingZeros");
    case "java/lang/Long#numberOfTrailingZeros(J)I": return host("longNumberOfTrailingZeros");
    case "java/lang/Integer#toHexString(I)Ljava/lang/String;": return host("intToHexString");
    case "java/lang/Integer#toBinaryString(I)Ljava/lang/String;": return host("intToBinaryString");
    case "java/lang/Integer#toOctalString(I)Ljava/lang/String;": return host("intToOctalString");
    case "java/lang/Long#toHexString(J)Ljava/lang/String;": return host("longToHexString");
    case "java/lang/Long#toBinaryString(J)Ljava/lang/String;": return host("longToBinaryString");
    case "java/lang/Long#toOctalString(J)Ljava/lang/String;": return host("longToOctalString");
    case "java/lang/Float#parseFloat(Ljava/lang/String;)F": return host("parseFloat");
    case "java/lang/Boolean#parseBoolean(Ljava/lang/String;)Z": return host("parseBool");
    case "java/lang/Character#isDigit(C)Z": return host("charIsDigit");
    case "java/lang/Character#isDigit(I)Z": return host("charIsDigit");
    case "java/lang/Character#isLetter(C)Z": return host("charIsLetter");
    case "java/lang/Character#isLetter(I)Z": return host("charIsLetter");
    case "java/lang/Character#isLetterOrDigit(C)Z": return host("charIsLetterOrDigit");
    case "java/lang/Character#isLetterOrDigit(I)Z": return host("charIsLetterOrDigit");
    case "java/lang/Character#isWhitespace(C)Z": return host("charIsWhitespace");
    case "java/lang/Character#isWhitespace(I)Z": return host("charIsWhitespace");
    case "java/lang/Character#toUpperCase(C)C": return host("charToUpper");
    case "java/lang/Character#toUpperCase(I)I": return host("charToUpper");
    case "java/lang/Character#toLowerCase(C)C": return host("charToLower");
    case "java/lang/Character#toLowerCase(I)I": return host("charToLower");
    // Object methods reached via dispatch fallback (not direct classify)
    case "java/lang/Object#toString()Ljava/lang/String;": return host("objToString");
    case "java/lang/Object#hashCode()I": return host("objHashCode");
    case "java/lang/Object#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Integer#hashCode()I": return inline("unboxI32");
    case "java/lang/Character#hashCode()I": return inline("unboxI32");
    case "java/lang/Short#hashCode()I": return inline("unboxI32");
    case "java/lang/Byte#hashCode()I": return inline("unboxI32");
    case "java/lang/Long#hashCode()I": return host("longHashCode");
    case "java/lang/Boolean#hashCode()I": return host("boolHashCode");
    case "java/lang/Float#hashCode()I": return host("floatHashCode");
    case "java/lang/Double#hashCode()I": return host("doubleHashCode");
    case "java/util/LinkedList#push(Ljava/lang/Object;)V": return host("listAddFirst");
    case "java/util/LinkedList#pop()Ljava/lang/Object;": return host("listRemoveFirst");
    case "java/util/Deque#push(Ljava/lang/Object;)V": return host("listAddFirst");
    case "java/util/Deque#pop()Ljava/lang/Object;": return host("listRemoveFirst");
    case "java/lang/Integer#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Long#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Boolean#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Float#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Double#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Character#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Byte#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Short#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/String#getBytes()[B": return host("strGetBytes");
    case "java/lang/String#getBytes(Ljava/lang/String;)[B": return host("strGetBytes");
    // --- classlib: collections / io / util (TeaVM-style pseudo-classes) ---
    case "java/lang/Object#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/ArrayList#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/LinkedList#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Arrays$ArrayList#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/HashMap#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/LinkedHashMap#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/HashSet#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/LinkedHashSet#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/HashMap$KeySet#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/HashMap$Values#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/HashMap$EntrySet#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/List#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Map#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Set#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Collection#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/AbstractMap$SimpleEntry#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Optional#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Random#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/StringTokenizer#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/io/ByteArrayInputStream#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/io/StringReader#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/io/BufferedReader#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/io/PrintWriter#equals(Ljava/lang/Object;)Z": return host("objEquals");
    case "java/lang/Object#hashCode()I": return host("objHashCode");
    case "java/util/ArrayList#hashCode()I": return host("objHashCode");
    case "java/util/LinkedList#hashCode()I": return host("objHashCode");
    case "java/util/Arrays$ArrayList#hashCode()I": return host("objHashCode");
    case "java/util/HashMap#hashCode()I": return host("objHashCode");
    case "java/util/LinkedHashMap#hashCode()I": return host("objHashCode");
    case "java/util/HashSet#hashCode()I": return host("objHashCode");
    case "java/util/LinkedHashSet#hashCode()I": return host("objHashCode");
    case "java/util/HashMap$KeySet#hashCode()I": return host("objHashCode");
    case "java/util/HashMap$Values#hashCode()I": return host("objHashCode");
    case "java/util/HashMap$EntrySet#hashCode()I": return host("objHashCode");
    case "java/util/List#hashCode()I": return host("objHashCode");
    case "java/util/Map#hashCode()I": return host("objHashCode");
    case "java/util/Set#hashCode()I": return host("objHashCode");
    case "java/util/Collection#hashCode()I": return host("objHashCode");
    case "java/util/AbstractMap$SimpleEntry#hashCode()I": return host("objHashCode");
    case "java/util/Optional#hashCode()I": return host("objHashCode");
    case "java/util/Random#hashCode()I": return host("objHashCode");
    case "java/util/StringTokenizer#hashCode()I": return host("objHashCode");
    case "java/io/ByteArrayInputStream#hashCode()I": return host("objHashCode");
    case "java/io/StringReader#hashCode()I": return host("objHashCode");
    case "java/io/BufferedReader#hashCode()I": return host("objHashCode");
    case "java/io/PrintWriter#hashCode()I": return host("objHashCode");
    case "java/lang/Object#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/ArrayList#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/LinkedList#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/Arrays$ArrayList#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/HashMap#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/LinkedHashMap#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/HashSet#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/LinkedHashSet#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/HashMap$KeySet#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/HashMap$Values#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/HashMap$EntrySet#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/List#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/Map#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/Set#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/Collection#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/AbstractMap$SimpleEntry#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/Optional#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/Random#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/StringTokenizer#toString()Ljava/lang/String;": return host("objToString");
    case "java/io/ByteArrayInputStream#toString()Ljava/lang/String;": return host("objToString");
    case "java/io/StringReader#toString()Ljava/lang/String;": return host("objToString");
    case "java/io/BufferedReader#toString()Ljava/lang/String;": return host("objToString");
    case "java/io/PrintWriter#toString()Ljava/lang/String;": return host("objToString");
    case "java/util/ArrayList#add(Ljava/lang/Object;)Z": return host("listAdd");
    case "java/util/LinkedList#add(Ljava/lang/Object;)Z": return host("listAdd");
    case "java/util/Arrays$ArrayList#add(Ljava/lang/Object;)Z": return host("listAdd");
    case "java/util/List#add(Ljava/lang/Object;)Z": return host("listAdd");
    case "java/util/Collection#add(Ljava/lang/Object;)Z": return host("listAdd");
    case "java/util/ArrayList#size()I": return host("listSize");
    case "java/util/LinkedList#size()I": return host("listSize");
    case "java/util/Arrays$ArrayList#size()I": return host("listSize");
    case "java/util/List#size()I": return host("listSize");
    case "java/util/Collection#size()I": return host("listSize");
    case "java/util/ArrayList#isEmpty()Z": return host("listIsEmpty");
    case "java/util/LinkedList#isEmpty()Z": return host("listIsEmpty");
    case "java/util/Arrays$ArrayList#isEmpty()Z": return host("listIsEmpty");
    case "java/util/List#isEmpty()Z": return host("listIsEmpty");
    case "java/util/Collection#isEmpty()Z": return host("listIsEmpty");
    case "java/util/ArrayList#contains(Ljava/lang/Object;)Z": return host("listContains");
    case "java/util/LinkedList#contains(Ljava/lang/Object;)Z": return host("listContains");
    case "java/util/Arrays$ArrayList#contains(Ljava/lang/Object;)Z": return host("listContains");
    case "java/util/List#contains(Ljava/lang/Object;)Z": return host("listContains");
    case "java/util/Collection#contains(Ljava/lang/Object;)Z": return host("listContains");
    case "java/util/ArrayList#clear()V": return host("listClear");
    case "java/util/LinkedList#clear()V": return host("listClear");
    case "java/util/Arrays$ArrayList#clear()V": return host("listClear");
    case "java/util/List#clear()V": return host("listClear");
    case "java/util/Collection#clear()V": return host("listClear");
    case "java/util/ArrayList#iterator()Ljava/util/Iterator;": return host("listIterator");
    case "java/util/LinkedList#iterator()Ljava/util/Iterator;": return host("listIterator");
    case "java/util/Arrays$ArrayList#iterator()Ljava/util/Iterator;": return host("listIterator");
    case "java/util/List#iterator()Ljava/util/Iterator;": return host("listIterator");
    case "java/util/Collection#iterator()Ljava/util/Iterator;": return host("listIterator");
    case "java/util/ArrayList#toArray()[Ljava/lang/Object;": return host("listToArray");
    case "java/util/LinkedList#toArray()[Ljava/lang/Object;": return host("listToArray");
    case "java/util/Arrays$ArrayList#toArray()[Ljava/lang/Object;": return host("listToArray");
    case "java/util/List#toArray()[Ljava/lang/Object;": return host("listToArray");
    case "java/util/Collection#toArray()[Ljava/lang/Object;": return host("listToArray");
    case "java/util/ArrayList#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/LinkedList#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/Arrays$ArrayList#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/List#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/Collection#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/ArrayList#add(ILjava/lang/Object;)V": return host("listAddAt");
    case "java/util/LinkedList#add(ILjava/lang/Object;)V": return host("listAddAt");
    case "java/util/Arrays$ArrayList#add(ILjava/lang/Object;)V": return host("listAddAt");
    case "java/util/List#add(ILjava/lang/Object;)V": return host("listAddAt");
    case "java/util/ArrayList#get(ILjava/lang/Object;)Ljava/lang/Object;": return host("listGet");
    case "java/util/LinkedList#get(ILjava/lang/Object;)Ljava/lang/Object;": return host("listGet");
    case "java/util/Arrays$ArrayList#get(ILjava/lang/Object;)Ljava/lang/Object;": return host("listGet");
    case "java/util/ArrayList#get(I)Ljava/lang/Object;": return host("listGet");
    case "java/util/LinkedList#get(I)Ljava/lang/Object;": return host("listGet");
    case "java/util/Arrays$ArrayList#get(I)Ljava/lang/Object;": return host("listGet");
    case "java/util/List#get(I)Ljava/lang/Object;": return host("listGet");
    case "java/util/ArrayList#set(ILjava/lang/Object;)Ljava/lang/Object;": return host("listSet");
    case "java/util/LinkedList#set(ILjava/lang/Object;)Ljava/lang/Object;": return host("listSet");
    case "java/util/Arrays$ArrayList#set(ILjava/lang/Object;)Ljava/lang/Object;": return host("listSet");
    case "java/util/List#set(ILjava/lang/Object;)Ljava/lang/Object;": return host("listSet");
    case "java/util/ArrayList#remove(I)Ljava/lang/Object;": return host("listRemoveAt");
    case "java/util/LinkedList#remove(I)Ljava/lang/Object;": return host("listRemoveAt");
    case "java/util/Arrays$ArrayList#remove(I)Ljava/lang/Object;": return host("listRemoveAt");
    case "java/util/List#remove(I)Ljava/lang/Object;": return host("listRemoveAt");
    case "java/util/ArrayList#remove(Ljava/lang/Object;)Z": return host("listRemoveObj");
    case "java/util/LinkedList#remove(Ljava/lang/Object;)Z": return host("listRemoveObj");
    case "java/util/Arrays$ArrayList#remove(Ljava/lang/Object;)Z": return host("listRemoveObj");
    case "java/util/List#remove(Ljava/lang/Object;)Z": return host("listRemoveObj");
    case "java/util/ArrayList#indexOf(Ljava/lang/Object;)I": return host("listIndexOf");
    case "java/util/LinkedList#indexOf(Ljava/lang/Object;)I": return host("listIndexOf");
    case "java/util/Arrays$ArrayList#indexOf(Ljava/lang/Object;)I": return host("listIndexOf");
    case "java/util/List#indexOf(Ljava/lang/Object;)I": return host("listIndexOf");
    case "java/util/ArrayList#lastIndexOf(Ljava/lang/Object;)I": return host("listLastIndexOf");
    case "java/util/LinkedList#lastIndexOf(Ljava/lang/Object;)I": return host("listLastIndexOf");
    case "java/util/Arrays$ArrayList#lastIndexOf(Ljava/lang/Object;)I": return host("listLastIndexOf");
    case "java/util/List#lastIndexOf(Ljava/lang/Object;)I": return host("listLastIndexOf");
    case "java/util/ArrayList#listIterator()Ljava/util/ListIterator;": return host("listListIterator");
    case "java/util/LinkedList#listIterator()Ljava/util/ListIterator;": return host("listListIterator");
    case "java/util/Arrays$ArrayList#listIterator()Ljava/util/ListIterator;": return host("listListIterator");
    case "java/util/List#listIterator()Ljava/util/ListIterator;": return host("listListIterator");
    case "java/util/ArrayList#listIterator(I)Ljava/util/ListIterator;": return host("listListIteratorIdx");
    case "java/util/LinkedList#listIterator(I)Ljava/util/ListIterator;": return host("listListIteratorIdx");
    case "java/util/Arrays$ArrayList#listIterator(I)Ljava/util/ListIterator;": return host("listListIteratorIdx");
    case "java/util/List#listIterator(I)Ljava/util/ListIterator;": return host("listListIteratorIdx");
    case "java/util/ArrayList#subList(II)Ljava/util/List;": return host("listSubList");
    case "java/util/LinkedList#subList(II)Ljava/util/List;": return host("listSubList");
    case "java/util/Arrays$ArrayList#subList(II)Ljava/util/List;": return host("listSubList");
    case "java/util/List#subList(II)Ljava/util/List;": return host("listSubList");
    case "java/util/ArrayList#ensureCapacity(I)V": return host("listEnsure");
    case "java/util/LinkedList#ensureCapacity(I)V": return host("listEnsure");
    case "java/util/Arrays$ArrayList#ensureCapacity(I)V": return host("listEnsure");
    case "java/util/List#ensureCapacity(I)V": return host("listEnsure");
    case "java/util/ArrayList#trimToSize()V": return host("listTrim");
    case "java/util/LinkedList#trimToSize()V": return host("listTrim");
    case "java/util/Arrays$ArrayList#trimToSize()V": return host("listTrim");
    case "java/util/List#trimToSize()V": return host("listTrim");
    case "java/util/LinkedList#getFirst()Ljava/lang/Object;": return host("listGetFirst");
    case "java/util/LinkedList#getLast()Ljava/lang/Object;": return host("listGetLast");
    case "java/util/LinkedList#addFirst(Ljava/lang/Object;)V": return host("listAddFirst");
    case "java/util/LinkedList#addLast(Ljava/lang/Object;)V": return host("listAddLast");
    case "java/util/LinkedList#removeFirst()Ljava/lang/Object;": return host("listRemoveFirst");
    case "java/util/LinkedList#removeLast()Ljava/lang/Object;": return host("listRemoveLast");
    case "java/util/LinkedList#removeFirstOccurrence(Ljava/lang/Object;)Z": return host("listRemoveObj");
    case "java/util/LinkedList#pollFirst()Ljava/lang/Object;": return host("listRemoveFirst");
    case "java/util/LinkedList#pollLast()Ljava/lang/Object;": return host("listRemoveLast");
    case "java/util/LinkedList#peekFirst()Ljava/lang/Object;": return host("listGetFirst");
    case "java/util/LinkedList#peekLast()Ljava/lang/Object;": return host("listGetLast");
    case "java/util/HashMap#put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("mapPut");
    case "java/util/LinkedHashMap#put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("mapPut");
    case "java/util/Map#put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("mapPut");
    case "java/util/HashMap#get(Ljava/lang/Object;)Ljava/lang/Object;": return host("mapGet");
    case "java/util/LinkedHashMap#get(Ljava/lang/Object;)Ljava/lang/Object;": return host("mapGet");
    case "java/util/Map#get(Ljava/lang/Object;)Ljava/lang/Object;": return host("mapGet");
    case "java/util/HashMap#getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("mapGetOrDefault");
    case "java/util/LinkedHashMap#getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("mapGetOrDefault");
    case "java/util/Map#getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("mapGetOrDefault");
    case "java/util/HashMap#containsKey(Ljava/lang/Object;)Z": return host("mapContainsKey");
    case "java/util/LinkedHashMap#containsKey(Ljava/lang/Object;)Z": return host("mapContainsKey");
    case "java/util/Map#containsKey(Ljava/lang/Object;)Z": return host("mapContainsKey");
    case "java/util/HashMap#containsValue(Ljava/lang/Object;)Z": return host("mapContainsValue");
    case "java/util/LinkedHashMap#containsValue(Ljava/lang/Object;)Z": return host("mapContainsValue");
    case "java/util/Map#containsValue(Ljava/lang/Object;)Z": return host("mapContainsValue");
    case "java/util/HashMap#remove(Ljava/lang/Object;)Ljava/lang/Object;": return host("mapRemove");
    case "java/util/LinkedHashMap#remove(Ljava/lang/Object;)Ljava/lang/Object;": return host("mapRemove");
    case "java/util/Map#remove(Ljava/lang/Object;)Ljava/lang/Object;": return host("mapRemove");
    case "java/util/HashMap#size()I": return host("mapSize");
    case "java/util/LinkedHashMap#size()I": return host("mapSize");
    case "java/util/Map#size()I": return host("mapSize");
    case "java/util/HashMap#isEmpty()Z": return host("mapIsEmpty");
    case "java/util/LinkedHashMap#isEmpty()Z": return host("mapIsEmpty");
    case "java/util/Map#isEmpty()Z": return host("mapIsEmpty");
    case "java/util/HashMap#clear()V": return host("mapClear");
    case "java/util/LinkedHashMap#clear()V": return host("mapClear");
    case "java/util/Map#clear()V": return host("mapClear");
    case "java/util/HashMap#putAll(Ljava/util/Map;)V": return host("mapPutAll");
    case "java/util/LinkedHashMap#putAll(Ljava/util/Map;)V": return host("mapPutAll");
    case "java/util/Map#putAll(Ljava/util/Map;)V": return host("mapPutAll");
    case "java/util/HashMap#keySet()Ljava/util/Set;": return host("mapKeySet");
    case "java/util/LinkedHashMap#keySet()Ljava/util/Set;": return host("mapKeySet");
    case "java/util/Map#keySet()Ljava/util/Set;": return host("mapKeySet");
    case "java/util/HashMap#values()Ljava/util/Collection;": return host("mapValues");
    case "java/util/LinkedHashMap#values()Ljava/util/Collection;": return host("mapValues");
    case "java/util/Map#values()Ljava/util/Collection;": return host("mapValues");
    case "java/util/HashMap#entrySet()Ljava/util/Set;": return host("mapEntrySet");
    case "java/util/LinkedHashMap#entrySet()Ljava/util/Set;": return host("mapEntrySet");
    case "java/util/Map#entrySet()Ljava/util/Set;": return host("mapEntrySet");
    case "java/util/Map#entry(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map$Entry;": return host("entryNew");
    case "java/util/HashSet#add(Ljava/lang/Object;)Z": return host("setAdd");
    case "java/util/LinkedHashSet#add(Ljava/lang/Object;)Z": return host("setAdd");
    case "java/util/Set#add(Ljava/lang/Object;)Z": return host("setAdd");
    case "java/util/HashSet#contains(Ljava/lang/Object;)Z": return host("setContains");
    case "java/util/LinkedHashSet#contains(Ljava/lang/Object;)Z": return host("setContains");
    case "java/util/Set#contains(Ljava/lang/Object;)Z": return host("setContains");
    case "java/util/HashSet#remove(Ljava/lang/Object;)Z": return host("setRemoveElem");
    case "java/util/LinkedHashSet#remove(Ljava/lang/Object;)Z": return host("setRemoveElem");
    case "java/util/Set#remove(Ljava/lang/Object;)Z": return host("setRemoveElem");
    case "java/util/HashSet#size()I": return host("setSize");
    case "java/util/LinkedHashSet#size()I": return host("setSize");
    case "java/util/Set#size()I": return host("setSize");
    case "java/util/HashSet#isEmpty()Z": return host("setIsEmpty");
    case "java/util/LinkedHashSet#isEmpty()Z": return host("setIsEmpty");
    case "java/util/Set#isEmpty()Z": return host("setIsEmpty");
    case "java/util/HashSet#clear()V": return host("setClear");
    case "java/util/LinkedHashSet#clear()V": return host("setClear");
    case "java/util/Set#clear()V": return host("setClear");
    case "java/util/HashSet#iterator()Ljava/util/Iterator;": return host("setIterator");
    case "java/util/LinkedHashSet#iterator()Ljava/util/Iterator;": return host("setIterator");
    case "java/util/Set#iterator()Ljava/util/Iterator;": return host("setIterator");
    case "java/util/HashSet#toArray()[Ljava/lang/Object;": return host("setToArray");
    case "java/util/LinkedHashSet#toArray()[Ljava/lang/Object;": return host("setToArray");
    case "java/util/Set#toArray()[Ljava/lang/Object;": return host("setToArray");
    case "java/util/HashSet#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/LinkedHashSet#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/Set#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/HashMap$KeySet#size()I": return host("setSize");
    case "java/util/HashMap$Values#size()I": return host("setSize");
    case "java/util/HashMap$EntrySet#size()I": return host("setSize");
    case "java/util/HashMap$KeySet#isEmpty()Z": return host("setIsEmpty");
    case "java/util/HashMap$Values#isEmpty()Z": return host("setIsEmpty");
    case "java/util/HashMap$EntrySet#isEmpty()Z": return host("setIsEmpty");
    case "java/util/HashMap$KeySet#clear()V": return host("viewClear");
    case "java/util/HashMap$Values#clear()V": return host("viewClear");
    case "java/util/HashMap$EntrySet#clear()V": return host("viewClear");
    case "java/util/HashMap$KeySet#contains(Ljava/lang/Object;)Z": return host("viewContains");
    case "java/util/HashMap$Values#contains(Ljava/lang/Object;)Z": return host("viewContains");
    case "java/util/HashMap$EntrySet#contains(Ljava/lang/Object;)Z": return host("viewContains");
    case "java/util/HashMap$KeySet#iterator()Ljava/util/Iterator;": return host("viewIterator");
    case "java/util/HashMap$Values#iterator()Ljava/util/Iterator;": return host("viewIterator");
    case "java/util/HashMap$EntrySet#iterator()Ljava/util/Iterator;": return host("viewIterator");
    case "java/util/HashMap$KeySet#toArray()[Ljava/lang/Object;": return host("setToArray");
    case "java/util/HashMap$Values#toArray()[Ljava/lang/Object;": return host("setToArray");
    case "java/util/HashMap$EntrySet#toArray()[Ljava/lang/Object;": return host("setToArray");
    case "java/util/HashMap$KeySet#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/HashMap$Values#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/util/HashMap$EntrySet#toArray([Ljava/lang/Object;)[Ljava/lang/Object;": return host("collToArrayInto");
    case "java/lang/Iterable#iterator()Ljava/util/Iterator;": return host("iterableIterator");
    case "java/util/Iterator#hasNext()Z": return host("iterHasNext");
    case "java/util/Iterator#next()Ljava/lang/Object;": return host("iterNext");
    case "java/util/Iterator#remove()V": return host("iterRemove");
    case "java/util/ListIterator#hasNext()Z": return host("iterHasNext");
    case "java/util/ListIterator#next()Ljava/lang/Object;": return host("iterNext");
    case "java/util/ListIterator#remove()V": return host("iterRemove");
    case "java/util/ListIterator#hasPrevious()Z": return host("iterHasPrev");
    case "java/util/ListIterator#previous()Ljava/lang/Object;": return host("iterPrev");
    case "java/util/ListIterator#nextIndex()I": return host("iterNextIndex");
    case "java/util/ListIterator#previousIndex()I": return host("iterPrevIndex");
    case "java/util/ListIterator#set(Ljava/lang/Object;)V": return host("iterSet");
    case "java/util/ListIterator#add(Ljava/lang/Object;)V": return host("iterAdd");
    case "java/util/Enumeration#hasMoreElements()Z": return host("tokenizerHasMore");
    case "java/util/Enumeration#nextElement()Ljava/lang/Object;": return host("tokenizerNext");
    case "java/util/Map$Entry#getKey()Ljava/lang/Object;": return host("entryGetKey");
    case "java/util/AbstractMap$SimpleEntry#getKey()Ljava/lang/Object;": return host("entryGetKey");
    case "java/util/Map$Entry#getValue()Ljava/lang/Object;": return host("entryGetValue");
    case "java/util/AbstractMap$SimpleEntry#getValue()Ljava/lang/Object;": return host("entryGetValue");
    case "java/util/Map$Entry#setValue(Ljava/lang/Object;)Ljava/lang/Object;": return host("entrySetValue");
    case "java/util/AbstractMap$SimpleEntry#setValue(Ljava/lang/Object;)Ljava/lang/Object;": return host("entrySetValue");
    case "java/util/Arrays#asList([Ljava/lang/Object;)Ljava/util/List;": return host("arraysAsList");
    case "java/util/Arrays#sort([I)V": return host("arraysSortIntArray");
    case "java/util/Arrays#sort([J)V": return host("arraysSortLongArray");
    case "java/util/Arrays#sort([D)V": return host("arraysSortDoubleArray");
    case "java/util/Arrays#sort([F)V": return host("arraysSortFloatArray");
    case "java/util/Arrays#sort([Ljava/lang/Object;)V": return host("arraysSortObjArray");
    case "java/util/Arrays#toString([I)Ljava/lang/String;": return host("arraysToStringInt");
    case "java/util/Arrays#toString([J)Ljava/lang/String;": return host("arraysToStringLong");
    case "java/util/Arrays#toString([D)Ljava/lang/String;": return host("arraysToStringDouble");
    case "java/util/Arrays#toString([F)Ljava/lang/String;": return host("arraysToStringFloat");
    case "java/util/Arrays#toString([Ljava/lang/Object;)Ljava/lang/String;": return host("arraysToStringObj");
    case "java/util/Arrays#equals([I[I)Z": return host("arraysEqualsInt");
    case "java/util/Arrays#equals([Ljava/lang/Object;[Ljava/lang/Object;)Z": return host("arraysEqualsObj");
    case "java/util/Collections#sort(Ljava/util/List;)V": return host("collSortList");
    case "java/util/Collections#reverse(Ljava/util/List;)V": return host("collReverseList");
    case "java/util/Collections#shuffle(Ljava/util/List;Ljava/util/Random;)V": return host("collShuffle");
    case "java/util/Collections#shuffle(Ljava/util/List;)V": return host("collShuffleOwn");
    case "java/util/Collections#emptyList()Ljava/util/List;": return host("collEmptyList");
    case "java/util/Collections#singletonList(Ljava/lang/Object;)Ljava/util/List;": return host("collSingletonList");
    case "java/util/Objects#equals(Ljava/lang/Object;Ljava/lang/Object;)Z": return host("objEquals");
    case "java/util/Objects#hashCode(Ljava/lang/Object;)I": return host("objHashCode");
    case "java/util/Objects#hash([Ljava/lang/Object;)I": return host("objectsHashArray");
    case "java/util/Objects#requireNonNull(Ljava/lang/Object;)Ljava/lang/Object;": return host("objectsRequireNonNull");
    case "java/util/Objects#toString(Ljava/lang/Object;)Ljava/lang/String;": return host("objToString");
    case "java/util/Objects#toString(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/String;": return host("objectsToStringDef");
    case "java/lang/System#arraycopy(Ljava/lang/Object;ILjava/lang/Object;II)V": return host("systemArraycopy");
    case "java/lang/System#currentTimeMillis()J": return host("systemCurrentTimeMillis");
    case "java/lang/System#nanoTime()J": return host("systemNanoTime");
    case "java/lang/System#identityHashCode(Ljava/lang/Object;)I": return inline("identityHash");
    case "java/util/Random#nextInt()I": return host("randomNextInt");
    case "java/util/Random#nextInt(I)I": return host("randomNextIntBound");
    case "java/util/Random#nextLong()J": return host("randomNextLong");
    case "java/util/Random#nextDouble()D": return host("randomNextDouble");
    case "java/util/Random#nextFloat()F": return host("randomNextFloat");
    case "java/util/Random#nextBoolean()Z": return host("randomNextBoolean");
    case "java/util/Random#nextBytes([B)V": return host("randomNextBytes");
    case "java/util/StringTokenizer#hasMoreTokens()Z": return host("tokenizerHasMore");
    case "java/util/StringTokenizer#nextToken()Ljava/lang/String;": return host("tokenizerNext");
    case "java/util/StringTokenizer#nextToken(Ljava/lang/String;)Ljava/lang/String;": return host("tokenizerNextDelims");
    case "java/util/StringTokenizer#countTokens()I": return host("tokenizerCount");
    case "java/util/StringTokenizer#nextElement()Ljava/lang/Object;": return host("tokenizerNext");
    case "java/util/StringTokenizer#hasMoreElements()Z": return host("tokenizerHasMore");
    case "java/util/Optional#of(Ljava/lang/Object;)Ljava/util/Optional;": return host("optionalOf");
    case "java/util/Optional#ofNullable(Ljava/lang/Object;)Ljava/util/Optional;": return host("optionalOfNullable");
    case "java/util/Optional#empty()Ljava/util/Optional;": return host("optionalEmpty");
    case "java/util/Optional#isPresent()Z": return host("optionalIsPresent");
    case "java/util/Optional#get()Ljava/lang/Object;": return host("optionalGet");
    case "java/util/Optional#orElse(Ljava/lang/Object;)Ljava/lang/Object;": return host("optionalOrElse");
    case "java/math/BigInteger#valueOf(J)Ljava/math/BigInteger;": return host("bigintValueOf");
    case "java/math/BigInteger#add(Ljava/math/BigInteger;)Ljava/math/BigInteger;": return host("bigintAdd");
    case "java/math/BigInteger#subtract(Ljava/math/BigInteger;)Ljava/math/BigInteger;": return host("bigintSub");
    case "java/math/BigInteger#multiply(Ljava/math/BigInteger;)Ljava/math/BigInteger;": return host("bigintMul");
    case "java/math/BigInteger#divide(Ljava/math/BigInteger;)Ljava/math/BigInteger;": return host("bigintDiv");
    case "java/math/BigInteger#remainder(Ljava/math/BigInteger;)Ljava/math/BigInteger;": return host("bigintRem");
    case "java/math/BigInteger#negate()Ljava/math/BigInteger;": return host("bigintNegate");
    case "java/math/BigInteger#abs()Ljava/math/BigInteger;": return host("bigintAbs");
    case "java/math/BigInteger#compareTo(Ljava/math/BigInteger;)I": return host("bigintCompare");
    case "java/math/BigInteger#signum()I": return host("bigintSignum");
    case "java/math/BigInteger#toString()Ljava/lang/String;": return host("bigintToString");
    case "java/math/BigInteger#intValue()I": return host("bigintIntValue");
    case "java/math/BigInteger#longValue()J": return host("bigintLongValue");
    case "java/math/BigInteger#pow(I)Ljava/math/BigInteger;": return host("bigintPow");
    case "java/math/BigInteger#shiftLeft(I)Ljava/math/BigInteger;": return host("bigintShiftLeft");
    case "java/math/BigInteger#shiftRight(I)Ljava/math/BigInteger;": return host("bigintShiftRight");
    case "java/io/ByteArrayOutputStream#write(I)V": return host("baosWriteInt");
    case "java/io/ByteArrayOutputStream#write([B)V": return host("baosWriteBytes");
    case "java/io/ByteArrayOutputStream#write([BII)V": return host("baosWriteBytesOff");
    case "java/io/ByteArrayOutputStream#toByteArray()[B": return host("baosToArray");
    case "java/io/ByteArrayOutputStream#size()I": return host("baosSize");
    case "java/io/ByteArrayOutputStream#toString()Ljava/lang/String;": return host("baosToString");
    case "java/io/ByteArrayOutputStream#reset()V": return host("baosReset");
    case "java/io/ByteArrayOutputStream#flush()V": return { type: "noop" };
    case "java/io/ByteArrayInputStream#read()I": return host("baisRead");
    case "java/io/ByteArrayInputStream#read([B)I": return host("baisReadBytes");
    case "java/io/ByteArrayInputStream#read([BII)I": return host("baisReadBytes");
    case "java/io/ByteArrayInputStream#available()I": return host("baisAvailable");
    case "java/io/ByteArrayInputStream#skip(J)J": return host("baisSkip");
    case "java/io/ByteArrayInputStream#close()V": return { type: "noop" };
    case "java/io/StringReader#read()I": return host("sreaderRead");
    case "java/io/StringReader#read([C)I": return host("sreaderReadChars");
    case "java/io/StringReader#read([CII)I": return host("sreaderReadChars");
    case "java/io/StringReader#ready()Z": return host("sreaderReady");
    case "java/io/StringReader#close()V": return { type: "noop" };
    case "java/io/StringWriter#write(Ljava/lang/String;)V": return host("swriterWriteStr");
    case "java/io/StringWriter#write(I)V": return host("swriterWriteInt");
    case "java/io/StringWriter#write([CII)V": return host("swriterWriteChars");
    case "java/io/StringWriter#write([C)V": return host("swriterWriteFullArray");
    case "java/io/StringWriter#toString()Ljava/lang/String;": return host("swriterString");
    case "java/io/StringWriter#flush()V": return { type: "noop" };
    case "java/io/StringWriter#close()V": return { type: "noop" };
    case "java/io/StringWriter#getBuffer()Ljava/lang/StringBuilder;": return host("swriterGetBuffer");
    // --- java.io.File family (in-memory VFS) ---
    case "java/io/File#getPath()Ljava/lang/String;": return host("fileGetPath");
    case "java/io/File#getName()Ljava/lang/String;": return host("fileGetName");
    case "java/io/File#getParent()Ljava/lang/String;": return host("fileGetParent");
    case "java/io/File#getParentFile()Ljava/io/File;": return host("fileGetParentFile");
    case "java/io/File#getAbsolutePath()Ljava/lang/String;": return host("fileGetAbsPath");
    case "java/io/File#getCanonicalPath()Ljava/lang/String;": return host("fileGetAbsPath");
    case "java/io/File#exists()Z": return host("fileExists");
    case "java/io/File#isFile()Z": return host("fileIsFile");
    case "java/io/File#isDirectory()Z": return host("fileIsDirectory");
    case "java/io/File#canRead()Z": return host("fileCanRead");
    case "java/io/File#canWrite()Z": return host("fileCanWrite");
    case "java/io/File#canExecute()Z": return host("fileCanExecute");
    case "java/io/File#length()J": return host("fileLength");
    case "java/io/File#lastModified()J": return host("fileLastModified");
    case "java/io/File#delete()Z": return host("fileDelete");
    case "java/io/File#mkdir()Z": return host("fileMkdir");
    case "java/io/File#mkdirs()Z": return host("fileMkdirs");
    case "java/io/File#createNewFile()Z": return host("fileCreateNewFile");
    case "java/io/File#renameTo(Ljava/io/File;)Z": return host("fileRenameTo");
    case "java/io/File#list()[Ljava/lang/String;": return host("fileListStr");
    case "java/io/File#toString()Ljava/lang/String;": return host("fileToString");
    case "java/io/File#equals(Ljava/lang/Object;)Z": return host("fileEquals");
    case "java/io/File#hashCode()I": return host("fileHashCode");
    case "java/io/File#compareTo(Ljava/io/File;)I": return host("fileCompareTo");
    case "java/io/File#compareTo(Ljava/lang/Object;)I": return host("fileCompareTo");
    case "java/io/FileInputStream#read()I": return host("fisRead");
    case "java/io/FileInputStream#read([B)I": return host("fisReadAll");
    case "java/io/FileInputStream#read([BII)I": return host("fisReadBytes");
    case "java/io/FileInputStream#available()I": return host("fisAvailable");
    case "java/io/FileInputStream#close()V": return host("fisClose");
    case "java/io/FileInputStream#skip(J)J": return host("fisSkip");
    case "java/io/InputStream#read()I": return host("fisRead");
    case "java/io/InputStream#read([B)I": return host("fisReadAll");
    case "java/io/InputStream#read([BII)I": return host("fisReadBytes");
    case "java/io/InputStream#available()I": return host("fisAvailable");
    case "java/io/InputStream#close()V": return host("fisClose");
    case "java/io/InputStream#skip(J)J": return host("fisSkip");
    case "java/io/FileOutputStream#write(I)V": return host("fosWriteInt");
    case "java/io/FileOutputStream#write([B)V": return host("fosWriteAll");
    case "java/io/FileOutputStream#write([BII)V": return host("fosWriteBytes");
    case "java/io/FileOutputStream#flush()V": return host("fosFlush");
    case "java/io/FileOutputStream#close()V": return host("fosClose");
    case "java/io/OutputStream#write(I)V": return host("fosWriteInt");
    case "java/io/OutputStream#write([B)V": return host("fosWriteAll");
    case "java/io/OutputStream#write([BII)V": return host("fosWriteBytes");
    case "java/io/OutputStream#flush()V": return host("fosFlush");
    case "java/io/OutputStream#close()V": return host("fosClose");
    case "java/io/RandomAccessFile#read()I": return host("rafRead");
    case "java/io/RandomAccessFile#read([B)I": return host("rafReadAll");
    case "java/io/RandomAccessFile#read([BII)I": return host("rafReadBytes");
    case "java/io/RandomAccessFile#write(I)V": return host("rafWriteInt");
    case "java/io/RandomAccessFile#write([B)V": return host("rafWriteAll");
    case "java/io/RandomAccessFile#write([BII)V": return host("rafWriteBytes");
    case "java/io/RandomAccessFile#seek(J)V": return host("rafSeek");
    case "java/io/RandomAccessFile#getFilePointer()J": return host("rafPos");
    case "java/io/RandomAccessFile#length()J": return host("rafLength");
    case "java/io/RandomAccessFile#setLength(J)V": return host("rafSetLength");
    case "java/io/RandomAccessFile#close()V": return host("rafClose");
    // --- java.net.URL value semantics (connections stay refused) ---
    case "java/net/URL#getProtocol()Ljava/lang/String;": return host("urlGetProtocol");
    case "java/net/URL#getHost()Ljava/lang/String;": return host("urlGetHost");
    case "java/net/URL#getPort()I": return host("urlGetPort");
    case "java/net/URL#getDefaultPort()I": return host("urlGetDefaultPort");
    case "java/net/URL#getPath()Ljava/lang/String;": return host("urlGetPath");
    case "java/net/URL#getFile()Ljava/lang/String;": return host("urlGetFile");
    case "java/net/URL#getQuery()Ljava/lang/String;": return host("urlGetQuery");
    case "java/net/URL#getRef()Ljava/lang/String;": return host("urlGetRef");
    case "java/net/URL#getAuthority()Ljava/lang/String;": return host("urlGetAuthority");
    case "java/net/URL#getUserInfo()Ljava/lang/String;": return host("urlGetUserInfo");
    case "java/net/URL#toString()Ljava/lang/String;": return host("urlToString");
    case "java/net/URL#toExternalForm()Ljava/lang/String;": return host("urlToString");
    case "java/net/URL#equals(Ljava/lang/Object;)Z": return host("urlEquals");
    case "java/net/URL#hashCode()I": return host("urlHashCode");
    case "java/net/URL#sameFile(Ljava/net/URL;)Z": return host("urlSameFile");
    case "java/net/URL#openStream()Ljava/io/InputStream;": return host("urlOpenStream");
    case "java/net/URL#openConnection()Ljava/net/URLConnection;": return host("urlOpenConnection");
    case "java/net/URL#openConnection(Ljava/net/Proxy;)Ljava/net/URLConnection;": return host("urlOpenConnectionProxy");
    // --- URLConnection / HttpURLConnection (sync-XHR transport) ---
    case "java/net/URLConnection#connect()V": return host("connConnect");
    case "java/net/URLConnection#getInputStream()Ljava/io/InputStream;": return host("connGetInputStream");
    case "java/net/URLConnection#getErrorStream()Ljava/io/InputStream;": return host("connGetErrorStream");
    case "java/net/URLConnection#getOutputStream()Ljava/io/OutputStream;": return host("connGetOutputStream");
    case "java/net/URLConnection#getURL()Ljava/net/URL;": return host("connGetURL");
    case "java/net/URLConnection#getRequestMethod()Ljava/lang/String;": return host("connGetRequestMethod");
    case "java/net/URLConnection#getContentType()Ljava/lang/String;": return host("connGetContentType");
    case "java/net/URLConnection#getContentLength()I": return host("connGetContentLength");
    case "java/net/URLConnection#getContentLengthLong()J": return host("connGetContentLengthLong");
    case "java/net/URLConnection#getContentEncoding()Ljava/lang/String;": return host("connGetContentEncoding");
    case "java/net/URLConnection#getLastModified()J": return host("connGetLastModified");
    case "java/net/URLConnection#getDate()J": return host("connGetDate");
    case "java/net/URLConnection#getExpiration()J": return host("connGetExpiration");
    case "java/net/URLConnection#getHeaderField(Ljava/lang/String;)Ljava/lang/String;": return host("connGetHeaderField");
    case "java/net/URLConnection#getHeaderFieldKey(I)Ljava/lang/String;": return host("connGetHeaderFieldKey");
    case "java/net/URLConnection#getHeaderField(I)Ljava/lang/String;": return host("connGetHeaderFieldAt");
    case "java/net/URLConnection#getHeaderFields()Ljava/util/Map;": return host("connGetHeaderFields");
    case "java/net/URLConnection#getRequestProperty(Ljava/lang/String;)Ljava/lang/String;": return host("connGetRequestProperty");
    case "java/net/URLConnection#setRequestProperty(Ljava/lang/String;Ljava/lang/String;)V": return host("connSetRequestProperty");
    case "java/net/URLConnection#addRequestProperty(Ljava/lang/String;Ljava/lang/String;)V": return host("connAddRequestProperty");
    case "java/net/URLConnection#setDoOutput(Z)V": return host("connSetDoOutput");
    case "java/net/URLConnection#getDoOutput()Z": return host("connGetDoOutput");
    case "java/net/URLConnection#setDoInput(Z)V": return host("connSetDoInput");
    case "java/net/URLConnection#setUseCaches(Z)V": return host("connSetUseCaches");
    case "java/net/URLConnection#setConnectTimeout(I)V": return host("connSetConnectTimeout");
    case "java/net/URLConnection#setReadTimeout(I)V": return host("connSetReadTimeout");
    case "java/net/URLConnection#disconnect()V": return host("connDisconnect");
    case "java/net/HttpURLConnection#getResponseCode()I": return host("connGetResponseCode");
    case "java/net/HttpURLConnection#getResponseMessage()Ljava/lang/String;": return host("connGetResponseMessage");
    case "java/net/HttpURLConnection#setRequestMethod(Ljava/lang/String;)V": return host("connSetRequestMethod");
    case "java/net/HttpURLConnection#getRequestMethod()Ljava/lang/String;": return host("connGetRequestMethod");
    case "java/net/HttpURLConnection#usingProxy()Z": return host("connUsingProxy");
    case "java/net/HttpURLConnection#getInstanceFollowRedirects()Z": return host("httpGetInstanceFollowRedirects");
    case "java/net/HttpURLConnection#setInstanceFollowRedirects(Z)V": return host("httpSetInstanceFollowRedirects");
    // --- Socket / InetAddress (gateway bridge) ---
    case "java/net/Socket#getInputStream()Ljava/io/InputStream;": return host("sockGetInputStream");
    case "java/net/Socket#getOutputStream()Ljava/io/OutputStream;": return host("sockGetOutputStream");
    case "java/net/Socket#close()V": return host("sockClose");
    case "java/net/Socket#isClosed()Z": return host("sockIsClosed");
    case "java/net/Socket#isConnected()Z": return host("sockIsConnected");
    case "java/net/Socket#getInetAddress()Ljava/net/InetAddress;": return host("sockGetInetAddress");
    case "java/net/Socket#getPort()I": return host("sockGetPort");
    case "java/net/Socket#getLocalPort()I": return host("sockGetLocalPort");
    case "java/net/Socket#getRemoteSocketAddress()Ljava/net/SocketAddress;": return host("sockGetRemoteSocketAddress");
    case "java/net/Socket#connect(Ljava/net/SocketAddress;)V": return host("sockConnectAddr");
    case "java/net/Socket#connect(Ljava/net/SocketAddress;I)V": return host("sockConnectAddrTimeout");
    case "java/net/Socket#setTcpNoDelay(Z)V": return host("sockSetTcpNoDelay");
    case "java/net/Socket#setSoTimeout(I)V": return host("sockSetSoTimeout");
    case "java/net/Socket#shutdownInput()V": return host("sockShutdownInput");
    case "java/net/Socket#shutdownOutput()V": return host("sockShutdownOutput");
    case "java/net/Socket#toString()Ljava/lang/String;": return host("sockToString");
    case "java/net/InetAddress#getByName(Ljava/lang/String;)Ljava/net/InetAddress;": return host("inetGetByName");
    case "java/net/InetAddress#getLocalHost()Ljava/net/InetAddress;": return host("inetGetLocalHost");
    case "java/net/InetAddress#getHostName()Ljava/lang/String;": return host("inetGetHostName");
    case "java/net/InetAddress#getHostAddress()Ljava/lang/String;": return host("inetGetHostAddress");
    case "java/net/InetAddress#toString()Ljava/lang/String;": return host("inetToString");
    case "java/net/InetAddress#equals(Ljava/lang/Object;)Z": return host("inetEquals");
    case "java/net/InetAddress#hashCode()I": return host("inetHashCode");
    case "java/net/InetSocketAddress#getHostString()Ljava/lang/String;": return host("isaGetHostString");
    case "java/net/InetSocketAddress#getHostName()Ljava/lang/String;": return host("isaGetHostName");
    case "java/net/InetSocketAddress#getPort()I": return host("isaGetPort");
    case "java/net/InetSocketAddress#toString()Ljava/lang/String;": return host("isaToString");
    // --- java.awt value classes ---
    case "java/awt/Point#move(II)V": return host("pointMove");
    case "java/awt/Point#translate(II)V": return host("pointTranslate");
    case "java/awt/Point#getLocation()Ljava/awt/Point;": return host("pointGetLocation");
    case "java/awt/Point#setLocation(II)V": return host("pointSetLocationXY");
    case "java/awt/Point#setLocation(Ljava/awt/Point;)V": return host("pointSetLocationPoint");
    case "java/awt/Point#setLocation(DD)V": return host("pointSetLocationDD");
    case "java/awt/Point#equals(Ljava/lang/Object;)Z": return host("pointEquals");
    case "java/awt/Point#hashCode()I": return host("pointHashCode");
    case "java/awt/Point#toString()Ljava/lang/String;": return host("pointToString");
    case "java/awt/Point2D#getX()D": return host("pointGetX");
    case "java/awt/Point2D#getY()D": return host("pointGetY");
    case "java/awt/Point2D#setLocation(DD)V": return host("pointSetLocationDD");
    case "java/awt/Dimension#setSize(II)V": return host("dimSetSizeWH");
    case "java/awt/Dimension#setSize(Ljava/awt/Dimension;)V": return host("dimSetSizeDim");
    case "java/awt/Dimension#setSize(DD)V": return host("dimSetSizeDD");
    case "java/awt/Dimension#getSize()Ljava/awt/Dimension;": return host("dimGetSize");
    case "java/awt/Dimension#equals(Ljava/lang/Object;)Z": return host("dimEquals");
    case "java/awt/Dimension#hashCode()I": return host("dimHashCode");
    case "java/awt/Dimension#toString()Ljava/lang/String;": return host("dimToString");
    case "java/awt/Dimension2D#getWidth()D": return host("dimGetWidth");
    case "java/awt/Dimension2D#getHeight()D": return host("dimGetHeight");
    case "java/awt/Dimension2D#setSize(DD)V": return host("dimSetSizeDD");
    case "java/io/BufferedReader#readLine()Ljava/lang/String;": return host("breaderReadLine");
    case "java/io/BufferedReader#read()I": return host("breaderReadChar");
    case "java/io/BufferedReader#close()V": return { type: "noop" };
    case "java/io/PrintWriter#print(Ljava/lang/String;)V": return host("pwriterPrintStr");
    case "java/io/PrintWriter#print(I)V": return host("pwriterPrintInt");
    case "java/io/PrintWriter#print(J)V": return host("pwriterPrintLong");
    case "java/io/PrintWriter#print(D)V": return host("pwriterPrintDouble");
    case "java/io/PrintWriter#print(Z)V": return host("pwriterPrintBool");
    case "java/io/PrintWriter#print(C)V": return host("pwriterPrintChar");
    case "java/io/PrintWriter#print(Ljava/lang/Object;)V": return host("pwriterPrintObj");
    case "java/io/PrintWriter#println(Ljava/lang/String;)V": return host("pwriterPrintlnStr");
    case "java/io/PrintWriter#println(I)V": return host("pwriterPrintlnInt");
    case "java/io/PrintWriter#println(J)V": return host("pwriterPrintlnLong");
    case "java/io/PrintWriter#println(D)V": return host("pwriterPrintlnDouble");
    case "java/io/PrintWriter#println(Z)V": return host("pwriterPrintlnBool");
    case "java/io/PrintWriter#println(C)V": return host("pwriterPrintlnChar");
    case "java/io/PrintWriter#println(Ljava/lang/Object;)V": return host("pwriterPrintlnObj");
    case "java/io/PrintWriter#println()V": return host("pwriterPrintln0");
    case "java/io/PrintWriter#flush()V": return { type: "noop" };
    case "java/io/PrintWriter#close()V": return { type: "noop" };
    // ---- headless AWT/Swing subset ----
    case "java/awt/image/BufferedImage#getWidth()I": return host("bufImgGetWidth");
    case "java/awt/image/BufferedImage#getHeight()I": return host("bufImgGetHeight");
    case "java/awt/image/BufferedImage#getType()I": return host("bufImgGetType");
    case "java/awt/image/BufferedImage#getRGB(II)I": return host("bufImgGetRGB");
    case "java/awt/image/BufferedImage#setRGB(III)V": return host("bufImgSetRGB");
    case "java/awt/image/BufferedImage#getRGB(IIII[III)[I": return host("bufImgGetRGBArr");
    case "java/awt/image/BufferedImage#setRGB(IIII[III)V": return host("bufImgSetRGBArr");
    case "java/awt/image/BufferedImage#createGraphics()Ljava/awt/Graphics2D;": return host("bufImgGetGraphics");
    case "java/awt/image/BufferedImage#getGraphics()Ljava/awt/Graphics;": return host("bufImgGetGraphics");
    case "java/awt/image/BufferedImage#getRaster()Ljava/awt/image/WritableRaster;": return host("bufImgGetRaster");
    case "java/awt/image/BufferedImage#getColorModel()Ljava/awt/image/ColorModel;": return host("bufImgGetColorModel");
    case "java/awt/image/BufferedImage#getData()Ljava/awt/image/WritableRaster;": return host("bufImgGetData");
    case "java/awt/image/BufferedImage#getData(Ljava/awt/Rectangle;)Ljava/awt/image/WritableRaster;": return host("bufImgGetDataRect");
    case "java/awt/image/BufferedImage#flush()V": return host("bufImgFlush");
    case "java/awt/image/BufferedImage#getSource()Ljava/awt/image/ImageProducer;": return host("bufImgGetSource");
    case "java/awt/image/BufferedImage#getPropertyNames()[Ljava/lang/String;": return host("bufImgGetPropNames");
    case "java/awt/image/BufferedImage#getProperty(Ljava/lang/String;Ljava/awt/image/ImageObserver;)Ljava/lang/Object;": return host("bufImgGetProp");
    case "java/awt/image/BufferedImage#isAlphaPremultiplied()Z": return host("bufImgIsAlphaPremult");
    case "java/awt/image/BufferedImage#getScaledInstance(IIILjava/awt/image/ImageObserver;)Ljava/awt/Image;": return host("bufImgScale");
    case "java/awt/Image#getWidth(Ljava/awt/image/ImageObserver;)I": return host("bufImgGetWidthObs");
    case "java/awt/Image#getHeight(Ljava/awt/image/ImageObserver;)I": return host("bufImgGetHeightObs");
    case "java/awt/Image#getDestinationWidth(Ljava/awt/image/ImageObserver;)I": return host("bufImgGetWidthObs");
    case "java/awt/Image#getDestinationHeight(Ljava/awt/image/ImageObserver;)I": return host("bufImgGetHeightObs");
    case "java/awt/Image#flush()V": return host("bufImgFlush");
    case "java/awt/Image#prepareImage(Ljava/awt/image/ImageObserver;)Z": return host("bufImgPrepare");
    case "java/awt/image/BufferedImage#prepareImage(Ljava/awt/image/ImageObserver;)Z": return host("bufImgPrepare");
    case "java/awt/Canvas#getGraphics()Ljava/awt/Graphics;": return host("canvasGetGraphics");
    case "java/awt/Canvas#paint(Ljava/awt/Graphics;)V": return host("canvasPaint");
    case "java/awt/Canvas#update(Ljava/awt/Graphics;)V": return host("canvasPaint");
    case "java/awt/Canvas#print(Ljava/awt/Graphics;)V": return host("canvasPaint");
    case "java/awt/Component#paint(Ljava/awt/Graphics;)V": return host("canvasPaint");
    case "java/awt/Component#update(Ljava/awt/Graphics;)V": return host("canvasPaint");
    case "java/awt/Component#print(Ljava/awt/Graphics;)V": return host("canvasPaint");
    case "java/awt/Component#getGraphics()Ljava/awt/Graphics;": return host("canvasGetGraphics");
    case "java/awt/Component#getWidth()I": return host("compGetWidth");
    case "java/awt/Component#getHeight()I": return host("compGetHeight");
    case "java/awt/Component#getSize()Ljava/awt/Dimension;": return host("compGetSize");
    case "java/awt/Component#getPreferredSize()Ljava/awt/Dimension;": return host("compGetPreferredSize");
    case "java/awt/Component#getMinimumSize()Ljava/awt/Dimension;": return host("compGetMinimumSize");
    case "java/awt/Component#getMaximumSize()Ljava/awt/Dimension;": return host("compGetPreferredSize");
    case "java/awt/Component#getLocation()Ljava/awt/Point;": return host("compGetLocation");
    case "java/awt/Component#getLocationOnScreen()Ljava/awt/Point;": return host("compGetLocation");
    case "java/awt/Component#getBackground()Ljava/awt/Color;": return host("compGetBackground");
    case "java/awt/Component#getForeground()Ljava/awt/Color;": return host("compGetForeground");
    case "java/awt/Component#setSize(II)V": return host("compSetSizeWH");
    case "java/awt/Component#setSize(Ljava/awt/Dimension;)V": return host("compSetSizeDim");
    case "java/awt/Component#resize(II)V": return host("compSetSizeWH");
    case "java/awt/Component#resize(Ljava/awt/Dimension;)V": return host("compSetSizeDim");
    case "java/awt/Component#setLocation(II)V": return host("compSetLocationXY");
    case "java/awt/Component#setLocation(Ljava/awt/Point;)V": return host("compSetLocationPt");
    case "java/awt/Component#move(II)V": return host("compSetLocationXY");
    case "java/awt/Component#setBounds(IIII)V": return host("compSetBoundsXYWH");
    case "java/awt/Component#setBounds(Ljava/awt/Rectangle;)V": return host("compSetBoundsRect");
    case "java/awt/Component#getX()I": return host("compGetX");
    case "java/awt/Component#getY()I": return host("compGetY");
    case "java/awt/Component#setBackground(Ljava/awt/Color;)V": return host("compSetBackground");
    case "java/awt/Component#setForeground(Ljava/awt/Color;)V": return host("compSetForeground");
    case "java/awt/Component#setVisible(Z)V": return host("compSetVisible");
    case "java/awt/Component#isVisible()Z": return host("compIsVisible");
    case "java/awt/Component#isShowing()Z": return host("compIsShowing");
    case "java/awt/Component#getBounds()Ljava/awt/Rectangle;": return host("compGetBounds");
    case "java/awt/Component#getParent()Ljava/awt/Container;": return host("compGetParent");
    case "java/awt/Component#getGraphicsConfiguration()Ljava/awt/GraphicsConfiguration;": return host("compGetGraphicsConfiguration");
    case "java/awt/Component#repaint()V": return host("compRepaint");
    case "java/awt/Component#repaint(J)V": return host("compRepaintJ");
    case "java/awt/Component#repaint(IIII)V": return host("compRepaintArgs");
    case "java/awt/Component#repaint(JIIII)V": return host("compRepaintJArgs");
    case "java/awt/Component#repaint(Ljava/awt/Rectangle;)V": return host("compRepaintRect");
    case "java/awt/Component#validate()V": return host("compValidate");
    case "java/awt/Component#invalidate()V": return host("compInvalidate");
    case "java/awt/Component#requestFocus()V": return host("compRequestFocus");
    case "java/awt/Component#requestFocusInWindow()Z": return host("compRequestFocusW");
    case "java/awt/Component#getName()Ljava/lang/String;": return host("compGetName");
    case "java/awt/Component#setName(Ljava/lang/String;)V": return host("compSetName");
    case "java/awt/Component#isEnabled()Z": return host("compIsEnabled");
    case "java/awt/Component#setEnabled(Z)V": return host("compSetEnabled");
    case "java/awt/Component#isFocusable()Z": return host("compIsFocusable");
    case "java/awt/Component#setFocusable(Z)V": return host("compSetFocusable");
    case "java/awt/Component#getFont()Ljava/awt/Font;": return host("compGetFont");
    case "java/awt/Component#setFont(Ljava/awt/Font;)V": return host("compSetFont");
    case "java/awt/Component#getTreeLock()Ljava/lang/Object;": return host("compGetTreeLock");
    case "java/awt/Component#getToolkit()Ljava/awt/Toolkit;": return host("compGetToolkit");
    case "java/awt/Component#getComponentOrientation()Ljava/awt/Component$Orientation;": return host("compGetComponentOrientation");
    case "java/awt/Component#getInsets()Ljava/awt/Insets;": return host("compGetInsets");
    case "java/awt/Component#toString()Ljava/lang/String;": return host("compToString");
    case "java/awt/Container#add(Ljava/awt/Component;)Ljava/awt/Component;": return host("contAdd");
    case "java/awt/Container#add(Ljava/awt/Component;I)Ljava/awt/Component;": return host("contAddIdx");
    case "java/awt/Container#add(Ljava/lang/String;Ljava/awt/Component;)Ljava/awt/Component;": return host("contAddConstr");
    case "java/awt/Container#add(Ljava/awt/Component;Ljava/lang/Object;)Ljava/awt/Component;": return host("contAddConstr");
    case "java/awt/Container#remove(Ljava/awt/Component;)V": return host("contRemove");
    case "java/awt/Container#removeAll()V": return host("contRemoveAll");
    case "java/awt/Container#getComponentCount()I": return host("contGetComponentCount");
    case "java/awt/Container#getComponent(I)Ljava/awt/Component;": return host("contGetComponent");
    case "java/awt/Container#getComponents()[Ljava/awt/Component;": return host("contGetComponents");
    case "java/awt/Container#doLayout()V": return host("contDoLayout");
    case "java/awt/Container#validate()V": return host("compValidate");
    case "java/awt/Container#getLayout()Ljava/awt/LayoutManager;": return host("contGetLayout");
    case "java/awt/Container#setLayout(Ljava/awt/LayoutManager;)V": return host("contSetLayout");
    case "java/awt/Container#isAncestorOf(Ljava/awt/Component;)Z": return host("contIsAncestorOf");
    case "java/awt/Graphics#drawLine(IIII)V": return host("gfxDrawLine");
    case "java/awt/Graphics#drawRect(IIII)V": return host("gfxDrawRect");
    case "java/awt/Graphics#fillRect(IIII)V": return host("gfxFillRect");
    case "java/awt/Graphics#clearRect(IIII)V": return host("gfxClearRect");
    case "java/awt/Graphics#drawOval(IIII)V": return host("gfxDrawOval");
    case "java/awt/Graphics#fillOval(IIII)V": return host("gfxFillOval");
    case "java/awt/Graphics#drawArc(IIIIII)V": return host("gfxDrawArc");
    case "java/awt/Graphics#fillArc(IIIIII)V": return host("gfxFillArc");
    case "java/awt/Graphics#drawString(Ljava/lang/String;II)V": return host("gfxDrawString");
    case "java/awt/Graphics#drawString(Ljava/lang/String;FF)V": return host("gfxDrawStringF");
    case "java/awt/Graphics#fillPolygon([I[II)V": return host("gfxFillPolygon");
    case "java/awt/Graphics#drawPolygon([I[II)V": return host("gfxDrawPolygon");
    case "java/awt/Graphics#drawPolyline([I[II)V": return host("gfxDrawPolygon");
    case "java/awt/Graphics#fillPolygon(Ljava/awt/Polygon;)V": return host("gfxFillPolygonObj");
    case "java/awt/Graphics#drawPolygon(Ljava/awt/Polygon;)V": return host("gfxDrawPolygonObj");
    case "java/awt/Graphics#copyArea(IIIIII)V": return host("gfxCopyArea");
    case "java/awt/Graphics#setColor(Ljava/awt/Color;)V": return host("gfxSetColor");
    case "java/awt/Graphics#getColor()Ljava/awt/Color;": return host("gfxGetColor");
    case "java/awt/Graphics#setPaintMode()V": return host("gfxSetPaintMode");
    case "java/awt/Graphics#setXORMode(Ljava/awt/Color;)V": return host("gfxSetXORMode");
    case "java/awt/Graphics#setFont(Ljava/awt/Font;)V": return host("gfxSetFont");
    case "java/awt/Graphics#getFont()Ljava/awt/Font;": return host("gfxGetFont");
    case "java/awt/Graphics#getClipBounds()Ljava/awt/Rectangle;": return host("gfxGetClipBounds");
    case "java/awt/Graphics#getClip()Ljava/awt/Shape;": return host("gfxGetClip");
    case "java/awt/Graphics#clipRect(IIII)V": return host("gfxClipRect");
    case "java/awt/Graphics#setClip(IIII)V": return host("gfxSetClipXYWH");
    case "java/awt/Graphics#setClip(Ljava/awt/Shape;)V": return host("gfxSetClipShape");
    case "java/awt/Graphics#translate(II)V": return host("gfxTranslate");
    case "java/awt/Graphics#create()Ljava/awt/Graphics;": return host("gfxCreate");
    case "java/awt/Graphics#create(IIII)Ljava/awt/Graphics;": return host("gfxCreateXYWH");
    case "java/awt/Graphics#dispose()V": return host("gfxDispose");
    case "java/awt/Graphics#finalize()V": return host("gfxFinalize");
    case "java/awt/Graphics#getTransform()Ljava/awt/geom/AffineTransform;": return host("gfxGetTransform");
    case "java/awt/Graphics#setTransform(Ljava/awt/geom/AffineTransform;)V": return host("gfxSetTransform");
    case "java/awt/Graphics#getStroke()Ljava/awt/Stroke;": return host("gfxGetStroke");
    case "java/awt/Graphics#setStroke(Ljava/awt/Stroke;)V": return host("gfxSetStroke");
    case "java/awt/Graphics#setRenderingHint(Ljava/awt/RenderingHints$Key;Ljava/lang/Object;)V": return host("gfxSetRenderingHint");
    case "java/awt/Graphics#getRenderingHint(Ljava/awt/RenderingHints$Key;)Ljava/lang/Object;": return host("gfxGetRenderingHint");
    case "java/awt/Graphics#drawImage(Ljava/awt/Image;IILjava/awt/image/ImageObserver;)Z": return host("gfxDrawImage5");
    case "java/awt/Graphics#drawImage(Ljava/awt/Image;IILjava/awt/Color;Ljava/awt/image/ImageObserver;)Z": return host("gfxDrawImage6");
    case "java/awt/Graphics#drawImage(Ljava/awt/Image;IIIILjava/awt/image/ImageObserver;)Z": return host("gfxDrawImage7");
    case "java/awt/Graphics#drawImage(Ljava/awt/Image;IIIILjava/awt/Color;Ljava/awt/image/ImageObserver;)Z": return host("gfxDrawImage8");
    case "java/awt/Graphics#drawImage(Ljava/awt/Image;IIIIIIIILjava/awt/image/ImageObserver;)Z": return host("gfxDrawImage11");
    case "java/awt/Graphics#drawImage(Ljava/awt/Image;IIIIIIIILjava/awt/Color;Ljava/awt/image/ImageObserver;)Z": return host("gfxDrawImage12");
    case "java/awt/Graphics#drawRenderedImage(Ljava/awt/image/RenderedImage;Ljava/awt/geom/AffineTransform;)V": return host("gfxDrawRenderedImage");
    case "java/awt/Graphics2D#drawImage(Ljava/awt/image/RenderedImage;Ljava/awt/geom/AffineTransform;Ljava/awt/image/ImageObserver;)Z": return host("gfxDrawRenderedImageObs");
    case "java/awt/Graphics2D#drawString(Ljava/lang/String;FF)V": return host("gfxDrawStringF");
    case "java/awt/Graphics2D#rotate(D)V": return host("gfxRotate");
    case "java/awt/Graphics2D#rotate(DDD)V": return host("gfxRotateXY");
    case "java/awt/Graphics2D#transform(Ljava/awt/geom/AffineTransform;)V": return host("gfxTransform");
    case "java/awt/Graphics2D#setTransform(Ljava/awt/geom/AffineTransform;)V": return host("gfxSetTransform");
    case "java/awt/Graphics2D#getTransform()Ljava/awt/geom/AffineTransform;": return host("gfxGetTransform");
    case "java/awt/Graphics2D#scale(DD)V": return host("gfxScale");
    case "java/awt/Graphics2D#shear(DD)V": return host("gfxShear");
    case "java/awt/Graphics2D#setComposite(Ljava/awt/Composite;)V": return host("gfxSetComposite");
    case "java/awt/Graphics2D#getComposite()Ljava/awt/Composite;": return host("gfxGetStroke");
    case "java/awt/Graphics2D#setPaint(Ljava/awt/Paint;)V": return host("gfxSetPaint");
    case "java/awt/Graphics2D#getPaint()Ljava/awt/Paint;": return host("gfxGetStroke");
    case "java/awt/Graphics2D#setStroke(Ljava/awt/Stroke;)V": return host("gfxSetStroke");
    case "java/awt/Graphics2D#getStroke()Ljava/awt/Stroke;": return host("gfxGetStroke");
    case "java/awt/Graphics2D#fill(Ljava/awt/Shape;)V": return host("gfxFillShape");
    case "java/awt/Graphics2D#draw(Ljava/awt/Shape;)V": return host("gfxDrawShape");
    case "java/awt/Graphics2D#setColor(Ljava/awt/Color;)V": return host("gfxSetColor");
    case "java/awt/Graphics2D#getColor()Ljava/awt/Color;": return host("gfxGetColor");
    case "java/awt/Graphics2D#setFont(Ljava/awt/Font;)V": return host("gfxSetFont");
    case "java/awt/Graphics2D#getFont()Ljava/awt/Font;": return host("gfxGetFont");
    case "java/awt/Graphics2D#drawString(Ljava/lang/String;II)V": return host("gfxDrawString");
    case "java/awt/Graphics2D#dispose()V": return host("gfxDispose");
    case "java/awt/Graphics2D#create()Ljava/awt/Graphics2D;": return host("gfxCreate");
    case "java/awt/Graphics2D#create(IIII)Ljava/awt/Graphics2D;": return host("gfxCreateXYWH");
    case "java/awt/MouseInfo#getPointerInfo()Ljava/awt/PointerInfo;": return host("mouseInfoGetPtrInfo");
    case "java/awt/MouseInfo#getNumberOfButtons()I": return host("mouseInfoGetNumButtons");
    case "java/awt/PointerInfo#getLocation()Ljava/awt/Point;": return host("ptrInfoGetPoint");
    case "java/awt/PointerInfo#getDeviceNumber()I": return host("ptrInfoGetDeviceNumber");
    case "java/awt/Robot#createScreenCapture(Ljava/awt/Rectangle;)Ljava/awt/image/BufferedImage;": return host("robotCreateScreenCapture");
    case "java/awt/Robot#getPixelColor(II)Ljava/awt/Color;": return host("robotGetPixelColor");
    case "java/awt/Robot#mouseMove(II)V": return host("robotMouseMove");
    case "java/awt/Robot#mousePress(I)V": return host("robotMousePress");
    case "java/awt/Robot#mouseRelease(I)V": return host("robotMouseRelease");
    case "java/awt/Robot#mouseWheel(I)V": return host("robotMouseWheel");
    case "java/awt/Robot#keyPress(I)V": return host("robotKeyPress");
    case "java/awt/Robot#keyRelease(I)V": return host("robotKeyRelease");
    case "java/awt/Robot#delay(I)V": return host("robotDelay");
    case "java/awt/Robot#isAutoDelay()Z": return host("robotIsAutoDelay");
    case "java/awt/Robot#getAutoDelay()I": return host("robotGetAutoDelay");
    case "java/awt/Robot#setAutoDelay(I)V": return host("robotSetAutoDelay");
    case "java/awt/Robot#setAutoWaitForIdle(Z)V": return host("robotSetAutoWaitForIdle");
    case "java/awt/Robot#getAutoWaitForIdle()Z": return host("robotGetAutoWaitForIdle");
    case "java/awt/Robot#waitForIdle()V": return host("robotWaitForIdle");
    case "javax/swing/JOptionPane#showMessageDialog(Ljava/awt/Component;Ljava/lang/Object;)V": return host("optPaneShowMsg");
    case "javax/swing/JOptionPane#showMessageDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;I)V": return host("optPaneShowMsg4");
    case "javax/swing/JOptionPane#showMessageDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;ILjavax/swing/Icon;)V": return host("optPaneShowMsgIcon");
    case "javax/swing/JOptionPane#showMessageDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;I[Ljava/lang/Object;Ljava/lang/Object;)V": return host("optPaneShowMsgOpt");
    case "javax/swing/JOptionPane#showConfirmDialog(Ljava/awt/Component;Ljava/lang/Object;)I": return host("optPaneShowConfirm");
    case "javax/swing/JOptionPane#showConfirmDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;I)I": return host("optPaneShowConfirmIO");
    case "javax/swing/JOptionPane#showConfirmDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;II)I": return host("optPaneShowConfirmIOOpt");
    case "javax/swing/JOptionPane#showConfirmDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;II[Ljava/lang/Object;)I": return host("optPaneShowConfirmIOOptT");
    case "javax/swing/JOptionPane#showInputDialog(Ljava/awt/Component;Ljava/lang/Object;)Ljava/lang/String;": return host("optPaneShowInput");
    case "javax/swing/JOptionPane#showInputDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/String;": return host("optPaneShowInputSel");
    case "javax/swing/JOptionPane#showInputDialog(Ljava/awt/Component;Ljava/lang/Object;I)Ljava/lang/String;": return host("optPaneShowInputSel");
    case "javax/swing/JOptionPane#showInputDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;I)Ljava/lang/String;": return host("optPaneShowInput4");
    case "javax/swing/JOptionPane#showInputDialog(Ljava/awt/Component;Ljava/lang/Object;[Ljava/lang/Object;Ljava/lang/String;ILjava/lang/Object;)Ljava/lang/String;": return host("optPaneShowInputOptObj");
    case "javax/swing/JOptionPane#showInputDialog(Ljava/awt/Component;Ljava/lang/Object;[Ljava/lang/Object;Ljava/lang/String;I)Ljava/lang/String;": return host("optPaneShowInputOpt");
    case "javax/swing/JOptionPane#showOptionDialog(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;IILjavax/swing/Icon;[Ljava/lang/Object;Ljava/lang/Object;)I": return host("optPaneShowOption");
    case "javax/swing/JOptionPane#createDialog(Ljava/awt/Component;Ljava/lang/String;)Ljavax/swing/JDialog;": return host("optPaneCreateDialog");
    case "javax/swing/JOptionPane#createDialog(Ljava/lang/String;Ljava/lang/String;)Ljavax/swing/JDialog;": return host("optPaneCreateDialog");
    case "javax/swing/JOptionPane#getValue()Ljava/lang/Object;": return host("optPaneGetValue");
    case "javax/swing/JOptionPane#getOptions()[Ljava/lang/Object;": return host("optPaneGetOptions");
    case "javax/swing/JOptionPane#getInitialValue()Ljava/lang/Object;": return host("optPaneGetInitialValue");
    case "javax/swing/JOptionPane#setValue(Ljava/lang/Object;)V": return host("optPaneSetValue");
    case "javax/swing/JOptionPane#setOptions([Ljava/lang/Object;)V": return host("optPaneSetOptions");
    case "javax/swing/JOptionPane#setInitialValue(Ljava/lang/Object;)V": return host("optPaneSetInitialValue");
    case "javax/swing/JOptionPane#getMessage()Ljava/lang/Object;": return host("optPaneGetMessage");
    case "javax/swing/JOptionPane#setMessage(Ljava/lang/Object;)V": return host("optPaneSetMessage");
    case "javax/swing/JOptionPane#getMessageType()I": return host("optPaneGetMessageType");
    case "javax/swing/JOptionPane#setMessageType(I)V": return host("optPaneSetMessageType");
    case "javax/swing/JOptionPane#getOptionType()I": return host("optPaneGetOptionType");
    case "javax/swing/JOptionPane#setOptionType(I)V": return host("optPaneSetOptionType");
    case "javax/swing/UIManager#get(Ljava/lang/Object;)Ljava/lang/Object;": return host("uiMgrGet");
    case "javax/swing/UIManager#get(Ljava/lang/Object;Ljava/util/Locale;)Ljava/lang/Object;": return host("uiMgrGet2");
    case "javax/swing/UIManager#getBoolean(Ljava/lang/Object;)Z": return host("uiMgrGetBoolean");
    case "javax/swing/UIManager#getBoolean(Ljava/lang/Object;Ljava/util/Locale;)Z": return host("uiMgrGetBoolean2");
    case "javax/swing/UIManager#getInt(Ljava/lang/Object;)I": return host("uiMgrGetInt");
    case "javax/swing/UIManager#getInt(Ljava/lang/Object;Ljava/util/Locale;)I": return host("uiMgrGetInt2");
    case "javax/swing/UIManager#getString(Ljava/lang/Object;)Ljava/lang/String;": return host("uiMgrGetString");
    case "javax/swing/UIManager#getString(Ljava/lang/Object;Ljava/util/Locale;)Ljava/lang/String;": return host("uiMgrGetString2");
    case "javax/swing/UIManager#getColor(Ljava/lang/Object;)Ljava/awt/Color;": return host("uiMgrGetColor");
    case "javax/swing/UIManager#getColor(Ljava/lang/Object;Ljava/util/Locale;)Ljava/awt/Color;": return host("uiMgrGetColor2");
    case "javax/swing/UIManager#getFont(Ljava/lang/Object;)Ljava/awt/Font;": return host("uiMgrGetFont");
    case "javax/swing/UIManager#getFont(Ljava/lang/Object;Ljava/util/Locale;)Ljava/awt/Font;": return host("uiMgrGetFont2");
    case "javax/swing/UIManager#getIcon(Ljava/lang/Object;)Ljavax/swing/Icon;": return host("uiMgrGetIcon");
    case "javax/swing/UIManager#getIcon(Ljava/lang/Object;Ljava/util/Locale;)Ljavax/swing/Icon;": return host("uiMgrGetIcon2");
    case "javax/swing/UIManager#getBorder(Ljava/lang/Object;)Ljavax/swing/border/Border;": return host("uiMgrGetBorder");
    case "javax/swing/UIManager#getBorder(Ljava/lang/Object;Ljava/util/Locale;)Ljavax/swing/border/Border;": return host("uiMgrGetBorder2");
    case "javax/swing/UIManager#put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": return host("uiMgrPut");
    case "javax/swing/UIManager#getDefaults()Ljavax/swing/UIDefaults;": return host("uiMgrGetDefaults");
    case "javax/swing/UIManager#getInstalledLookAndFeels()[Ljavax/swing/UIManager$LookAndFeelInfo;": return host("uiMgrGetInstalledLookAndFeels");
    case "javax/swing/UIManager#getLookAndFeel()Ljavax/swing/LookAndFeel;": return host("uiMgrGetLookAndFeel");
    case "javax/swing/UIManager#setLookAndFeel(Ljava/lang/String;)V": return host("uiMgrSetLookAndFeelS");
    case "javax/swing/UIManager#setLookAndFeel(Ljavax/swing/LookAndFeel;)V": return host("uiMgrSetLookAndFeelC");
    case "javax/swing/UIManager#getSystemLookAndFeelClassName()Ljava/lang/String;": return host("uiMgrGetSystemLookAndFeelClassName");
    case "javax/swing/UIManager#getCrossPlatformLookAndFeelClassName()Ljava/lang/String;": return host("uiMgrGetCrossPlatformLookAndFeelClassName");
    case "javax/swing/UIManager$LookAndFeelInfo#getName()Ljava/lang/String;": return host("lafInfoGetName");
    case "javax/swing/UIManager$LookAndFeelInfo#getClassName()Ljava/lang/String;": return host("lafInfoGetClassName");
    case "java/awt/BorderLayout#getHgap()I": return host("borderLayoutGetHgap");
    case "java/awt/BorderLayout#getVgap()I": return host("borderLayoutGetVgap");
    case "java/awt/BorderLayout#setHgap(I)V": return host("borderLayoutSetHgap");
    case "java/awt/BorderLayout#setVgap(I)V": return host("borderLayoutSetVgap");
    case "java/awt/BorderLayout#toString()Ljava/lang/String;": return host("borderLayoutToString");
    case "java/awt/BorderLayout#addLayoutComponent(Ljava/lang/String;Ljava/awt/Component;)V": return host("blAdd");
    case "java/awt/BorderLayout#minimumLayoutSize(Ljava/awt/Container;)Ljava/awt/Dimension;": return host("blMinSize");
    case "java/awt/BorderLayout#preferredLayoutSize(Ljava/awt/Container;)Ljava/awt/Dimension;": return host("blPrefSize");
    case "java/awt/BorderLayout#layoutContainer(Ljava/awt/Container;)V": return { type: "noop" };
    case "java/awt/BorderLayout#removeLayoutComponent(Ljava/awt/Component;)V": return { type: "noop" };
    case "javax/swing/JFileChooser#showOpenDialog(Ljava/awt/Component;)I": return host("chooserShowOpenDialog");
    case "javax/swing/JFileChooser#showSaveDialog(Ljava/awt/Component;)I": return host("chooserShowSaveDialog");
    case "javax/swing/JFileChooser#showDialog(Ljava/awt/Component;Ljava/lang/String;)I": return host("chooserShowDialog");
    case "javax/swing/JFileChooser#getSelectedFile()Ljava/io/File;": return host("chooserGetSelectedFile");
    case "javax/swing/JFileChooser#setSelectedFile(Ljava/io/File;)V": return host("chooserSetSelectedFile");
    case "javax/swing/JFileChooser#getSelectedFiles()[Ljava/io/File;": return host("chooserGetSelectedFiles");
    case "javax/swing/JFileChooser#setSelectedFiles([Ljava/io/File;)V": return host("chooserSetSelectedFiles");
    case "javax/swing/JFileChooser#getCurrentDirectory()Ljava/io/File;": return host("chooserGetCurrentDirectory");
    case "javax/swing/JFileChooser#setCurrentDirectory(Ljava/io/File;)V": return host("chooserSetCurrentDirectory");
    case "javax/swing/JFileChooser#getFileFilter()Ljavax/swing/filechooser/FileFilter;": return host("chooserGetFileFilter");
    case "javax/swing/JFileChooser#setFileFilter(Ljavax/swing/filechooser/FileFilter;)V": return host("chooserSetFileFilter");
    case "javax/swing/JFileChooser#getFileSelectionMode()I": return host("chooserGetFileSelectionMode");
    case "javax/swing/JFileChooser#setFileSelectionMode(I)V": return host("chooserSetFileSelectionMode");
    case "javax/swing/JFileChooser#isMultiSelectionEnabled()Z": return host("chooserIsMultiSelectionEnabled");
    case "javax/swing/JFileChooser#setMultiSelectionEnabled(Z)V": return host("chooserSetMultiSelectionEnabled");
    case "javax/swing/JFileChooser#getDialogTitle()Ljava/lang/String;": return host("chooserGetDialogTitle");
    case "javax/swing/JFileChooser#setDialogTitle(Ljava/lang/String;)V": return host("chooserSetDialogTitle");
    case "javax/swing/JFileChooser#getDialogType()I": return host("chooserGetDialogType");
    case "javax/swing/JFileChooser#setDialogType(I)V": return host("chooserSetDialogType");
    case "javax/swing/JFileChooser#approveSelection()V": return host("chooserApproveSelection");
    case "javax/swing/JFileChooser#cancelSelection()V": return host("chooserCancelSelection");
    case "javax/swing/JFileChooser#rescanCurrentDirectory()V": return host("chooserRescanCurrentDirectory");
    case "javax/swing/JFileChooser#setFileView(Ljavax/swing/filechooser/FileView;)V": return host("chooserSetFileView");
    case "javax/swing/JFileChooser#getFileView()Ljavax/swing/filechooser/FileView;": return host("chooserGetFileView");
    case "javax/swing/JFileChooser#ensureSelectedFileIsValid()Z": return host("chooserEnsuredSelectedFileIsValid");
    case "javax/swing/JFileChooser#getAccessory()Ljava/awt/Component;": return host("chooserGetAccessory");
    case "javax/swing/JFileChooser#setAccessory(Ljava/awt/Component;)V": return host("chooserSetAccessory");
    case "javax/swing/JFileChooser#getAcceptAllFileFilter()Ljavax/swing/filechooser/FileNameExtensionFilter;": return host("chooserGetAcceptAll");
    case "javax/swing/JFileChooser#getUI()Ljavax/swing/plaf/FileChooserUI;": return host("chooserGetUI");
    case "javax/swing/JFileChooser#getUIClassID()Ljava/lang/String;": return host("chooserGetUIClassID");
    case "javax/swing/filechooser/FileNameExtensionFilter#accept(Ljava/io/File;)Z": return host("fnFilterAccept");
    case "javax/swing/filechooser/FileNameExtensionFilter#getDescription()Ljava/lang/String;": return host("fnFilterGetDescription");
    case "javax/swing/filechooser/FileNameExtensionFilter#getExtensions()[Ljava/lang/String;": return host("fnFilterGetExtensions");
    case "javax/swing/filechooser/FileNameExtensionFilter#setExtensions([Ljava/lang/String;)V": return host("fnFilterSetExtensions");
    case "javax/swing/filechooser/FileNameExtensionFilter#setDescription(Ljava/lang/String;)V": return host("fnFilterSetDescription");
    case "javax/swing/SwingUtilities#invokeLater(Ljava/lang/Runnable;)V": return { type: "dispatch", declaring: "java/lang/Runnable", name: "run", descriptor: "()V" };
    case "javax/swing/SwingUtilities#invokeAndWait(Ljava/lang/Runnable;)V": return { type: "dispatch", declaring: "java/lang/Runnable", name: "run", descriptor: "()V" };
    case "javax/swing/SwingUtilities#isEventDispatchThread()Z": return host("swingIsEventDispatchThread");
    case "javax/swing/SwingUtilities#valueOf(Z)Ljava/lang/String;": return host("swingValueOfBool");
    case "javax/swing/SwingUtilities#convertPoint(Ljava/awt/Component;IIZ)Ljava/awt/Point;": return host("swingConvertPointXY");
    case "javax/swing/SwingUtilities#convertPoint(Ljava/awt/Component;Ljava/awt/Point;Z)Ljava/awt/Point;": return host("swingIdentityPoint2nd");
    case "javax/swing/SwingUtilities#convertPointToScreen(Ljava/awt/Point;Ljava/awt/Component;)Ljava/awt/Point;": return host("swingIdentityPoint1st");
    case "javax/swing/SwingUtilities#convertPointFromScreen(Ljava/awt/Point;Ljava/awt/Component;)Ljava/awt/Point;": return host("swingIdentityPoint1st");
    case "javax/swing/SwingUtilities#getWindowAncestor(Ljava/awt/Component;)Ljava/awt/Window;": return host("swingGetWindowAncestor");
    case "java/awt/Color#getRGB()I": return host("colorGetRGB");
    case "java/awt/Color#getRed()I": return host("colorGetRed");
    case "java/awt/Color#getGreen()I": return host("colorGetGreen");
    case "java/awt/Color#getBlue()I": return host("colorGetBlue");
    case "java/awt/Color#getAlpha()I": return host("colorGetAlpha");
    case "java/awt/Color#brighter()Ljava/awt/Color;": return host("colorBrighter");
    case "java/awt/Color#darker()Ljava/awt/Color;": return host("colorDarker");
    case "java/awt/Color#equals(Ljava/lang/Object;)Z": return host("colorEquals");
    case "java/awt/Color#hashCode()I": return host("colorHashCode");
    case "java/awt/Color#toString()Ljava/lang/String;": return host("colorToString");
    case "java/awt/Color#getHSBColor(FFF)Ljava/awt/Color;": return host("colorGetHSBColor");
    case "java/awt/Color#RGBtoHSB(III[F)[F": return host("colorRGBtoHSB");
    case "java/awt/Color#HSBtoRGB(FFF)I": return host("colorHSBtoRGB");
    case "java/awt/Color#decode(Ljava/lang/String;)Ljava/awt/Color;": return host("colorDecode");
    case "java/awt/Color#getColor(Ljava/lang/String;)Ljava/awt/Color;": return host("colorGetColor");
    case "java/awt/Color#getColor(Ljava/lang/String;Ljava/awt/Color;)Ljava/awt/Color;": return host("colorGetColorDef");
    case "java/awt/Color#getColorSpace()Ljava/awt/color/ColorSpace;": return host("colorGetColorSpace");
    case "java/awt/Color#getTransparency()I": return host("colorGetTransparency");
    case "java/awt/Color#getComponents(Ljava/awt/color/ColorSpace;)[F": return host("colorGetComponents");
    case "java/awt/Color#getRGBComponents()[F": return host("colorGetRGBComponents");
    case "java/awt/Color#getRGBColorComponents([F)[F": return host("colorGetRGBColorComponents");
    case "java/awt/Color#getRGBColorComponents(Ljava/awt/color/ColorSpace;[F)[F": return host("colorGetRGBColorComponentsCS");
    case "java/awt/Rectangle#toString()Ljava/lang/String;": return host("rectToString");
    case "java/awt/Rectangle#equals(Ljava/lang/Object;)Z": return host("rectEquals");
    case "java/awt/Rectangle#hashCode()I": return host("rectHashCode");
    case "java/awt/Rectangle#getSize()Ljava/awt/Dimension;": return host("rectGetSize");
    case "java/awt/Rectangle#getLocation()Ljava/awt/Point;": return host("rectGetLocation");
    case "java/awt/Rectangle#getBounds()Ljava/awt/Rectangle;": return host("rectGetBounds");
    case "java/awt/Rectangle#getCenterPoint()Ljava/awt/Point;": return host("rectGetCenterPoint");
    case "java/awt/Rectangle#setBounds(IIII)V": return host("rectSetBounds4");
    case "java/awt/Rectangle#setBounds(Ljava/awt/Rectangle;)V": return host("rectSetBoundsRect");
    case "java/awt/Rectangle#setLocation(II)V": return host("rectSetLocationXY");
    case "java/awt/Rectangle#setLocation(Ljava/awt/Point;)V": return host("rectSetLocationPt");
    case "java/awt/Rectangle#setSize(II)V": return host("rectSetSizeWH");
    case "java/awt/Rectangle#setSize(Ljava/awt/Dimension;)V": return host("rectSetSizeDim");
    case "java/awt/Rectangle#translate(II)V": return host("rectTranslate");
    case "java/awt/Rectangle#grow(II)V": return host("rectGrow");
    case "java/awt/Rectangle#contains(II)Z": return host("rectContainsXY");
    case "java/awt/Rectangle#contains(Ljava/awt/Point;)Z": return host("rectContainsPt");
    case "java/awt/Rectangle#contains(Ljava/awt/Rectangle;)Z": return host("rectContainsRect");
    case "java/awt/Rectangle#intersects(Ljava/awt/Rectangle;)Z": return host("rectIntersects");
    case "java/awt/Rectangle#union(Ljava/awt/Rectangle;)V": return host("rectUnion");
    case "java/awt/Rectangle#intersection(Ljava/awt/Rectangle;)V": return host("rectIntersection");
    case "java/awt/Rectangle#add(Ljava/awt/Point;)V": return host("rectAddPt");
    case "java/awt/Rectangle#add(Ljava/awt/Rectangle;)V": return host("rectAddRect");
    case "java/awt/Rectangle#isEmpty()Z": return host("rectIsEmpty");
    case "java/awt/Rectangle2D#getX()D": return host("rectGetX");
    case "java/awt/Rectangle2D#getY()D": return host("rectGetY");
    case "java/awt/Rectangle2D#getWidth()D": return host("rectGetWidthD");
    case "java/awt/Rectangle2D#getHeight()D": return host("rectGetHeightD");
    case "java/awt/Rectangle2D#getMinX()D": return host("rectGetMinX");
    case "java/awt/Rectangle2D#getMinY()D": return host("rectGetMinY");
    case "java/awt/Rectangle2D#getMaxX()D": return host("rectGetMaxX");
    case "java/awt/Rectangle2D#getMaxY()D": return host("rectGetMaxY");
    case "java/awt/Rectangle2D#getCenterX()D": return host("rectGetCenterX");
    case "java/awt/Rectangle2D#getCenterY()D": return host("rectGetCenterY");
    case "java/awt/Rectangle2D#setRect(DDDD)V": return host("rectSetRectD");
    case "java/awt/Rectangle2D#setRect(Ljava/awt/geom/Rectangle2D;)V": return host("rectSetRectR2D");
    case "java/awt/Rectangle2D#contains(DD)Z": return host("rectContainsDD");
    case "java/awt/Rectangle2D#out()Z": return host("rectOutOfBounds");
    case "java/awt/Insets#toString()Ljava/lang/String;": return host("insetsToString");
    case "java/awt/Insets#clone()Ljava/lang/Object;": return host("insetsClone");
    case "javax/swing/Icon#getIconWidth()I": return host("iconGetWidth");
    case "javax/swing/Icon#getIconHeight()I": return host("iconGetHeight");
    case "javax/swing/Icon#paintIcon(Ljava/awt/Component;Ljava/awt/Graphics;II)V": return host("iconPaint");
    case "java/awt/geom/AffineTransform#getScaleX()D": return host("affineGetScaleX");
    case "java/awt/geom/AffineTransform#getScaleY()D": return host("affineGetScaleY");
    case "java/awt/geom/AffineTransform#getShearX()D": return host("affineGetShearX");
    case "java/awt/geom/AffineTransform#getShearY()D": return host("affineGetShearY");
    case "java/awt/geom/AffineTransform#getTranslateX()D": return host("affineGetTranslateX");
    case "java/awt/geom/AffineTransform#getTranslateY()D": return host("affineGetTranslateY");
    case "java/awt/geom/AffineTransform#setToIdentity()V": return host("affineSetIdentity");
    case "java/awt/geom/AffineTransform#setToScale(DD)V": return host("affineSetToScale");
    case "java/awt/geom/AffineTransform#setToScale(FF)V": return host("affineSetToScaleF");
    case "java/awt/geom/AffineTransform#setToTranslation(DD)V": return host("affineSetToTranslation");
    case "java/awt/geom/AffineTransform#setToTranslation(FF)V": return host("affineSetToTranslationF");
    case "java/awt/geom/AffineTransform#setToRotation(D)V": return host("affineSetToRotation");
    case "java/awt/geom/AffineTransform#setToRotation(DDD)V": return host("affineSetToRotationXY");
    case "java/awt/geom/AffineTransform#setToShear(DD)V": return host("affineSetToShear");
    case "java/awt/geom/AffineTransform#rotate(D)V": return host("affineRotate");
    case "java/awt/geom/AffineTransform#rotate(DDD)V": return host("affineRotateXY");
    case "java/awt/geom/AffineTransform#scale(DD)V": return host("affineScale");
    case "java/awt/geom/AffineTransform#shear(DD)V": return host("affineShear");
    case "java/awt/geom/AffineTransform#translate(DD)V": return host("affineTranslate");
    case "java/awt/geom/AffineTransform#translate(FF)V": return host("affineTranslateF");
    case "java/awt/geom/AffineTransform#concatenate(Ljava/awt/geom/AffineTransform;)V": return host("affineConcatenate");
    case "java/awt/geom/AffineTransform#premultiply(Ljava/awt/geom/AffineTransform;)V": return host("affinePremultiply");
    case "java/awt/geom/AffineTransform#createConcatenation(Ljava/awt/geom/AffineTransform;)Ljava/awt/geom/AffineTransform;": return host("affineCreateConcatenation");
    case "java/awt/geom/AffineTransform#inverse()Ljava/awt/geom/AffineTransform;": return host("affineInverse");
    case "java/awt/geom/AffineTransform#createInverse()Ljava/awt/geom/AffineTransform;": return host("affineCreateInverse");
    case "java/awt/geom/AffineTransform#getDeterminant()D": return host("affineDeterminant");
    case "java/awt/geom/AffineTransform#createTranslation(DD)Ljava/awt/geom/AffineTransform;": return host("affineCreateTranslationD");
    case "java/awt/geom/AffineTransform#createTranslation(FF)Ljava/awt/geom/AffineTransform;": return host("affineCreateTranslationF");
    case "java/awt/geom/AffineTransform#createRotation(D)Ljava/awt/geom/AffineTransform;": return host("affineCreateRotationD");
    case "java/awt/geom/AffineTransform#createRotation(DDD)Ljava/awt/geom/AffineTransform;": return host("affineCreateRotationXY");
    case "java/awt/geom/AffineTransform#createScale(DD)Ljava/awt/geom/AffineTransform;": return host("affineCreateScale");
    case "java/awt/geom/AffineTransform#createShear(DD)Ljava/awt/geom/AffineTransform;": return host("affineCreateShear");
    case "java/awt/geom/AffineTransform#clone()Ljava/lang/Object;": return host("affineClone");
    case "java/awt/geom/AffineTransform#toString()Ljava/lang/String;": return host("affineToString");
    case "java/awt/geom/AffineTransform#isIdentity()Z": return host("affineIsIdentity");
    // ---- Java serialization subset ----
    case "java/io/ObjectOutputStream#writeObject(Ljava/lang/Object;)V": return host("oosWriteObject");
    case "java/io/ObjectOutputStream#writeInt(I)V": return host("oosWriteInt");
    case "java/io/ObjectOutputStream#writeLong(J)V": return host("oosWriteLong");
    case "java/io/ObjectOutputStream#writeDouble(D)V": return host("oosWriteDouble");
    case "java/io/ObjectOutputStream#writeFloat(F)V": return host("oosWriteFloat");
    case "java/io/ObjectOutputStream#writeBoolean(Z)V": return host("oosWriteBoolean");
    case "java/io/ObjectOutputStream#writeByte(I)V": return host("oosWriteByte");
    case "java/io/ObjectOutputStream#writeChar(I)V": return host("oosWriteChar");
    case "java/io/ObjectOutputStream#writeShort(I)V": return host("oosWriteShort");
    case "java/io/ObjectOutputStream#write(I)V": return host("oosWrite");
    case "java/io/ObjectOutputStream#write([B)V": return host("oosWriteArr");
    case "java/io/ObjectOutputStream#write([BII)V": return host("oosWriteBytes");
    case "java/io/ObjectOutputStream#writeUTF(Ljava/lang/String;)V": return host("oosWriteUTF");
    case "java/io/ObjectOutputStream#writeChars(Ljava/lang/String;)V": return host("oosWriteChars");
    case "java/io/ObjectOutputStream#writeBytes(Ljava/lang/String;)V": return host("oosWriteBytesStr");
    case "java/io/ObjectOutputStream#flush()V": return host("oosFlush");
    case "java/io/ObjectOutputStream#close()V": return host("oosClose");
    case "java/io/ObjectOutputStream#reset()V": return host("oosReset");
    case "java/io/ObjectInputStream#readObject()Ljava/lang/Object;": return host("oisReadObject");
    case "java/io/ObjectInputStream#readInt()I": return host("oisReadInt");
    case "java/io/ObjectInputStream#readLong()J": return host("oisReadLong");
    case "java/io/ObjectInputStream#readDouble()D": return host("oisReadDouble");
    case "java/io/ObjectInputStream#readFloat()F": return host("oisReadFloat");
    case "java/io/ObjectInputStream#readBoolean()Z": return host("oisReadBoolean");
    case "java/io/ObjectInputStream#readByte()B": return host("oisReadByte");
    case "java/io/ObjectInputStream#readUnsignedByte()I": return host("oisReadUnsignedByte");
    case "java/io/ObjectInputStream#readChar()C": return host("oisReadChar");
    case "java/io/ObjectInputStream#readShort()S": return host("oisReadShort");
    case "java/io/ObjectInputStream#readUnsignedShort()I": return host("oisReadUnsignedShort");
    case "java/io/ObjectInputStream#read()I": return host("oisRead");
    case "java/io/ObjectInputStream#read([B)I": return host("oisReadArr");
    case "java/io/ObjectInputStream#read([BII)I": return host("oisReadBytes");
    case "java/io/ObjectInputStream#readUTF()Ljava/lang/String;": return host("oisReadUTF");
    case "java/io/ObjectInputStream#readFully([B)V": return host("oisReadFully");
    case "java/io/ObjectInputStream#readFully([BII)V": return host("oisReadFully3");
    case "java/io/ObjectInputStream#available()I": return host("oisAvailable");
    case "java/io/ObjectInputStream#close()V": return host("oisClose");
    case "java/io/ObjectInputStream#skip(J)J": return host("oisSkip");
    case "java/io/ObjectInputStream#mark(I)V": return host("oisMark");
    case "java/io/ObjectInputStream#reset()V": return host("oisResetMark");
    case "java/io/ObjectInputStream#markSupported()Z": return host("oisMarkSupported");
    // PrintStream (System.out / System.err)
    default:
      break;
  }

  if (owner === "java/io/PrintStream" || owner === "java/lang/PrintStream") {
    // We can't know out vs err from the owner alone; the emitter special-cases
    // PrintStream calls based on the receiver value. Coverage approves here.
    if (name === "println" || name === "print") return inline("printStream");
    return unsupportedOrStub(owner, name, desc, `PrintStream.${name} is not supported (only print/println overloads are)`);
  }

  if (owner.startsWith("java/") || owner.startsWith("javax/") || owner.startsWith("jdk/") || owner.startsWith("sun/")) {
    return unsupportedOrStub(owner, name, desc, `JDK API not in the translated subset: ${owner.replace(/\//g, ".")}.${name}${desc}`);
  }
  return unsupportedOrStub(owner, name, desc, `External dependency class not present in package: ${owner.replace(/\//g, ".")}.${name}`);
}

function isJdkClass(name: string) {
  return name.startsWith("java/") || name.startsWith("javax/") || name.startsWith("jdk/") || name.startsWith("sun/") || name.startsWith("com/sun/");
}

// ---------------------------------------------------------------------------
// Coverage assessment

export interface UnsupportedItem {
  where: string; // ClassName.method
  reason: string;
}

export interface CoverageResult {
  ok: boolean;
  entryKey: string;
  reachable: Map<string, MethodEntry>;
  reachableClasses: Set<string>;
  heights: Map<string, HeightInfo>;
  reasons: UnsupportedItem[];
  warnings: string[];
  usedImports: Set<string>;
  stringConstants: Set<string>;
  /** Best-effort stubbed calls (owner#name+desc), empty in strict mode. */
  stubs: string[];
}

const UNSUPPORTED_OPS = new Set([
  "jsr", "jsr_w", "ret", "multianewarray",
]);

export interface AssessOptions {
  /** Convert anyway: unsupported calls become runtime stubs (see CoverageResult.stubs). */
  bestEffort?: boolean;
}

export function assessTranslation(
  ctx: TranslatorContext,
  entryClass: string,
  entryName = "main",
  entryDesc = "([Ljava/lang/String;)V",
  opts: AssessOptions = {}
): CoverageResult {
  const entry = resolveMethodFrom(ctx, entryClass, entryName, entryDesc);
  const prevBestEffort = bestEffortMode;
  const stubList: string[] = [];
  const stubMsgs = new Set<string>();
  const lenientWarns: string[] = [];
  setBestEffort(!!opts.bestEffort, stubList, stubMsgs, lenientWarns);
  const finish = (r: CoverageResult): CoverageResult => { setBestEffort(prevBestEffort, null, null, null); return r; };
  const reasons: UnsupportedItem[] = [];
  const warnings: string[] = [];
  const reachable = new Map<string, MethodEntry>();
  const reachableClasses = new Set<string>();
  const heights = new Map<string, HeightInfo>();
  const usedImports = new Set<string>();
  const stringConstants = new Set<string>();
  const seenReason = new Set<string>();
  const addReason = (where: string, reason: string) => {
    const k = where + "|" + reason;
    if (seenReason.has(k)) return;
    seenReason.add(k);
    reasons.push({ where, reason });
  };

  if (!entry) {
    return finish({
      ok: false, entryKey: "", reachable, reachableClasses, heights,
      reasons: [{ where: entryClass, reason: `Entry point ${entryName}${entryDesc} not found` }],
      warnings, usedImports, stringConstants, stubs: [],
    });
  }

  const queue: MethodEntry[] = [entry];
  // Seed <clinit> methods for classes as they become reachable.
  const clinitSeeded = new Set<string>();
  const maybeSeedClinit = (className: string) => {
    if (clinitSeeded.has(className)) return;
    clinitSeeded.add(className);
    const cf = ctx.classes.get(className);
    const clinit = cf?.methods.find((m) => m.name === "<clinit>");
    if (clinit) queue.push({ owner: className, method: clinit, key: methodKey(className, "<clinit>", "()V") });
  };

  const pseudoRegister = (name: string) => { ctx.referencedClasses.add(name); };

  while (queue.length) {
    const item = queue.shift()!;
    if (reachable.has(item.key)) continue;
    reachable.set(item.key, item);
    reachableClasses.add(item.owner);
    maybeSeedClinit(item.owner);
    const cf = ctx.classes.get(item.owner);
    if (!cf) continue;
    const where = `${item.owner.replace(/\//g, ".")}.${item.method.name}`;
    if (!item.method.code) {
      if ((item.method.access & 0x0400) !== 0) continue; // abstract: never dispatched to directly
      addReason(where, "Method has no code attribute (native or abstract)");
      continue;
    }
    const hinfo = simulateHeights(item.method, cf);
    heights.set(item.key, hinfo);
    if (hinfo.error) addReason(where, `Bytecode validation failed: ${hinfo.error}`);

    if ((item.method.access & 0x0100) !== 0) addReason(where, "Method is native (JNI)");
    pseudoRegister(item.owner);
    for (const ex of item.method.exceptions) {
      if (ex.catchType !== 0) {
        const cn = cpClassName(cf, ex.catchType);
        pseudoRegister(cn);
        reachableClasses.add(cn);
      }
    }
    for (const bn of BUILTIN_EXCEPTIONS) pseudoRegister(bn);

    const enqueueLocal = (e: MethodEntry | null, ctxStr: string) => {
      if (!e) { addReason(where, ctxStr); return; }
      queue.push(e);
    };

    for (const ins of item.method.instructions) {
      if (UNSUPPORTED_OPS.has(ins.name)) {
        addReason(where, `Instruction ${ins.name} is not supported`);
      }
      const b = ins.operands;
      switch (ins.name) {
        case "ldc": case "ldc_w": case "ldc2_w": {
          const idx = ins.name === "ldc" ? b[0] : u2At(b, 0);
          const e = cf.cp[idx];
          if (!e) { addReason(where, `Bad constant pool index ${idx}`); break; }
          if (e.tag === 8) stringConstants.add(cpStringValue(cf, idx));
          else if (e.tag === 7) addReason(where, "Class literals (ldc Class) are not supported");
          else if (e.tag !== 3 && e.tag !== 4 && e.tag !== 5 && e.tag !== 6) {
            addReason(where, `ldc of constant-pool tag ${e.tag} is not supported`);
          }
          break;
        }
        case "new": {
          const target = cpClassName(cf, u2At(b, 0));
          pseudoRegister(target);
          reachableClasses.add(target);
          maybeSeedClinit(target);
          if (!ctx.classes.has(target) && !PSEUDO_SIZE[target]) {
            if (bestEffortMode) {
              warnings.push(`${where}: allocation of ${target.replace(/\//g, ".")} proceeds in best-effort mode; its <init> becomes a labeled stub when unsupported`);
            } else if (isJdkClass(target)) addReason(where, `Allocation of JDK class ${target.replace(/\//g, ".")} is not supported`);
            else addReason(where, `Allocation of missing external class ${target.replace(/\//g, ".")}`);
          }
          break;
        }
        case "getstatic": case "putstatic": case "getfield": case "putfield": {
          const ref = cpRef(cf, u2At(b, 0));
          pseudoRegister(ref.owner);
          reachableClasses.add(ref.owner);
          maybeSeedClinit(ref.owner);
          const isStatic = ins.name.endsWith("static");
          if (ref.owner === "java/lang/System" && !isStatic === false) { /* getstatic System.out */ }
          if (ref.owner === "java/lang/System" && (ref.name === "out" || ref.name === "err" || ref.name === "in")) {
            if (ins.name !== "getstatic") addReason(where, `Writing System.${ref.name} is not supported`);
            break;
          }
          if (!ctx.classes.has(ref.owner) && !PSEUDO_CLASS_OF[ref.owner]) {
            if (bestEffortMode) {
              warnings.push(`${where}: field ${ref.owner.replace(/\//g, ".")}.${ref.name} is absent in best-effort mode; a scratch slot is used`);
            } else if (ins.name === "getstatic" && isJdkClass(ref.owner)) {
              addReason(where, `JDK static field ${ref.owner.replace(/\//g, ".")}.${ref.name} is not supported`);
            } else if (!isJdkClass(ref.owner)) {
              addReason(where, `Field of missing external class ${ref.owner.replace(/\//g, ".")}.${ref.name}`);
            } else {
              addReason(where, `Field of unsupported JDK class ${ref.owner.replace(/\//g, ".")}.${ref.name}`);
            }
            break;
          }
          if (!isStatic && PSEUDO_FIELDS[ref.owner]) {
            const holder = findField(ctx, ref.owner, ref.name, ref.descriptor, false);
            if (!holder) addReason(where, `Field ${ref.owner}.${ref.name}:${ref.descriptor} is not part of the hosted value-class subset`);
            break;
          }
          if (ctx.classes.has(ref.owner) && isStatic) {
            const holder = findField(ctx, ref.owner, ref.name, ref.descriptor, true);
            if (!holder) addReason(where, `Static field ${ref.owner}.${ref.name} not found in package`);
          }
          if (!isStatic && ctx.classes.has(ref.owner)) {
            const holder = findField(ctx, ref.owner, ref.name, ref.descriptor, false);
            if (!holder) addReason(where, `Field ${ref.owner}.${ref.name}:${ref.descriptor} not found in package`);
          }
          break;
        }
        case "checkcast": case "instanceof": {
          const target = cpClassName(cf, u2At(b, 0));
          pseudoRegister(target);
          if (!target.startsWith("[") && !ctx.classes.has(target) && !PSEUDO_CLASS_OF[target] && !PSEUDO_INTERFACES[target] && !ctx.knownInterfaces.has(target)) {
            warnings.push(`${where}: cast/instanceof target ${target.replace(/\//g, ".")} is not in the package; it will never match`);
          }
          break;
        }
        case "anewarray": {
          const target = cpClassName(cf, u2At(b, 0));
          pseudoRegister(target);
          break;
        }
        case "invokestatic": case "invokespecial": case "invokevirtual": case "invokeinterface": {
          const ref = cpRef(cf, u2At(b, 0));
          pseudoRegister(ref.owner);
          const kindName = ins.name;
          if (kindName === "invokestatic") {
            const local = resolveMethodFrom(ctx, ref.owner, ref.name, ref.descriptor);
            if (local && ctx.classes.has(local.owner)) { queue.push(local); maybeSeedClinit(ref.owner); break; }
            const plan = classifyExternalCall(ref.owner, ref.name, ref.descriptor, kindName);
            if (plan.type === "host") usedImports.add(plan.importName);
            else if (plan.type === "unsupported") addReason(where, plan.reason);
            else if (plan.type === "dispatch") {
              // e.g. SwingUtilities.invokeLater(r) lowers to r.run(): enqueue
              // every guest implementor so emit can build the dispatch group.
              for (const cname of ctx.classes.keys()) {
                if (isAssignableTo(ctx, cname, plan.declaring)) {
                  const impl = resolveMethodFrom(ctx, cname, plan.name, plan.descriptor);
                  if (impl) queue.push(impl);
                }
              }
              const declImpl = resolveMethodFrom(ctx, plan.declaring, plan.name, plan.descriptor);
              if (declImpl) queue.push(declImpl);
            }
            else if (plan.type === "inline" || plan.type === "noop" || plan.type === "printlnObject") { /* handled by emit; no import needed */ }
            else if (plan.type === "stub") { /* best-effort: recorded in stubs via unsupportedOrStub */ }
            else addReason(where, `Static call ${ref.owner}.${ref.name} could not be resolved`);
          } else if (kindName === "invokespecial") {
            if (ref.name === "<init>") {
              const local = resolveMethodFrom(ctx, ref.owner, "<init>", ref.descriptor);
              // constructors are not inherited; require exact class
              const cfT = ctx.classes.get(ref.owner);
              const exact = cfT ? findMethodIn(cfT, "<init>", ref.descriptor) : null;
              if (exact) { queue.push({ owner: ref.owner, method: exact, key: methodKey(ref.owner, "<init>", ref.descriptor) }); maybeSeedClinit(ref.owner); break; }
              void local;
              const plan = classifyCtor(ref.owner, ref.descriptor);
              if (plan.type === "host") usedImports.add(plan.importName);
              else if (plan.type === "unsupported") addReason(where, plan.reason);
              break;
            }
            const local = resolveMethodFrom(ctx, item.owner, ref.name, ref.descriptor) ?? resolveMethodFrom(ctx, ref.owner, ref.name, ref.descriptor);
            if (local) { queue.push(local); break; }
            addReason(where, `invokespecial target ${ref.owner}.${ref.name} not found`);
          } else {
            // virtual / interface
            if (ref.name === "getClass" && ref.descriptor === "()Ljava/lang/Class;") {
              addReason(where, "Object.getClass() reflection is not supported");
              break;
            }
            if (ref.owner === "java/io/PrintStream" || ref.owner === "java/lang/PrintStream") {
              const plan = classifyExternalCall(ref.owner, ref.name, ref.descriptor, kindName);
              if (plan.type === "unsupported") addReason(where, plan.reason);
              break;
            }
            const declaringKnown = ctx.classes.has(ref.owner) || PSEUDO_CLASS_OF[ref.owner] !== undefined || ctx.knownInterfaces.has(ref.owner);
            // enqueue all overriding impls in package
            let enqueued = 0;
            for (const cname of ctx.classes.keys()) {
              if (isAssignableTo(ctx, cname, ref.owner)) {
                const impl = resolveMethodFrom(ctx, cname, ref.name, ref.descriptor);
                if (impl) { queue.push(impl); enqueued++; }
              }
            }
            const declImpl = resolveMethodFrom(ctx, ref.owner, ref.name, ref.descriptor);
            if (declImpl) queue.push(declImpl);
            if (!declaringKnown && enqueued === 0) {
              if (ref.owner === "java/lang/Object") { /* groups handle */ }
              else if (isJdkClass(ref.owner)) {
                const plan = classifyExternalCall(ref.owner, ref.name, ref.descriptor, kindName);
                if (plan.type === "unsupported") addReason(where, plan.reason);
              } else {
                addReason(where, `Virtual call on missing external type ${ref.owner.replace(/\//g, ".")}.${ref.name}`);
              }
            }
            if (isJdkClass(ref.owner) && !ctx.classes.has(ref.owner)) {
              // verify a pseudo implementation exists somewhere
              const anyPseudo = Object.keys(PSEUDO_CLASS_OF).some((pc) =>
                isAssignableTo(ctx, pc, ref.owner) && classifyExternalCall(pc === ref.owner ? pc : ref.owner, ref.name, ref.descriptor, kindName).type !== "unsupported" ||
                classifyExternalCall(ref.owner, ref.name, ref.descriptor, kindName).type !== "unsupported");
              if (!anyPseudo) {
                const plan = classifyExternalCall(ref.owner, ref.name, ref.descriptor, kindName);
                if (plan.type === "unsupported" && ref.owner !== "java/lang/Object") addReason(where, plan.reason);
              }
              if (ref.owner === "java/lang/String" || ref.owner === "java/lang/CharSequence") {
                const plan = classifyExternalCall("java/lang/String", ref.name, ref.descriptor, kindName);
                if (plan.type === "host") usedImports.add(plan.importName);
              }
            }
            enqueueLocal; // (void reference)
          }
          break;
        }
        case "invokedynamic": {
          const idx = u2At(b, 0);
          const e = cf.cp[idx];
          if (!e || e.tag !== 18) { addReason(where, "Bad invokedynamic"); break; }
          const boot = item.method.bootstrapMethods[e.bootstrapIndex];
          if (!boot) { addReason(where, "Missing BootstrapMethods entry"); break; }
          const handle = cf.cp[boot.handleRefIndex];
          if (!handle || handle.tag !== 15) { addReason(where, "Bad bootstrap handle"); break; }
          const href = cpRef(cf, handle.refIndex);
          if (href.owner === "java/lang/invoke/StringConcatFactory" && href.name === "makeConcatWithConstants") {
            const template = concatRecipeOf(cf, boot);
            stringConstants.add(template);
            // intern literal chunks
            for (const chunk of template.split("\u0001")) if (chunk) stringConstants.add(chunk);
            warnings.push(`${where}: string concatenation via invokedynamic translated from the bootstrap template`);
          } else {
            addReason(where, `invokedynamic via ${href.owner}.${href.name} is not supported (only StringConcatFactory string concatenation)`);
          }
          break;
        }
        case "wide": {
          const sub = b[0];
          if (!(sub === 0x84 || (sub >= 0x15 && sub <= 0x19) || (sub >= 0x36 && sub <= 0x3a))) {
            addReason(where, `wide opcode 0x${sub.toString(16)} not supported`);
          }
          break;
        }
        default: break;
      }
    }
  }

  // usedImports completeness: scan reachable host-plans again cheaply
  for (const item of reachable.values()) {
    const cf = ctx.classes.get(item.owner)!;
    for (const ins of item.method.instructions) {
      if (ins.name !== "invokevirtual" && ins.name !== "invokestatic" && ins.name !== "invokeinterface" && ins.name !== "invokespecial") continue;
      const ref = cpRef(cf, u2At(ins.operands, 0));
      const plan = classifyExternalCall(ref.owner, ref.name, ref.descriptor, ins.name);
      if (plan.type === "host") usedImports.add(plan.importName);
      if (plan.type === "inline" && plan.importName) usedImports.add(plan.importName);
      if (ins.name === "invokevirtual" && ref.name === "toString") {
        // dispatch will need objToString for Object fallback
        usedImports.add("objToString");
      }
    }
  }
  usedImports.add("emptyStringArray");
  for (const m of stubMsgs) stringConstants.add(m);
  if (stubList.length > 0) {
    warnings.push(`best-effort conversion: ${new Set(stubList).size} unsupported call(s) stubbed to throw UnsupportedOperationException at runtime`);
  }
  return finish({
    ok: reasons.length === 0,
    entryKey: entry.key,
    reachable, reachableClasses, heights, reasons,
    warnings: [...new Set([...warnings, ...lenientWarns])],
    usedImports, stringConstants,
    stubs: [...new Set(stubList)],
  });
}

export function classifyCtor(owner: string, desc: string): CallPlan {
  // Auxiliary handle types (Font, FileFilter, ...) allocate as plain shells;
  // only their identity matters to guest code.
  if (PSEUDO_AUX_CLASSES[owner] !== undefined && owner !== "java/awt/geom/AffineTransform") return { type: "noop" };
  if (isThrowableFamily(owner)) {
    if (desc === "()V" || desc === "(Ljava/lang/Throwable;)V") return { type: "noop" };
    if (desc === "(Ljava/lang/String;)V") return { type: "host", importName: "excInitMsg" };
    if (desc === "(Ljava/lang/String;Ljava/lang/Throwable;)V") return { type: "host", importName: "excInitMsg2" };
    return unsupportedOrStub(owner, "<init>", desc, `Throwable constructor ${owner.replace(/\//g, ".")}${desc} is not supported`);
  }
  switch (`${owner}#<init>${desc}`) {
    case "java/lang/Object#<init>()V": return { type: "noop" };
    case "java/lang/String#<init>()V": return { type: "noop" };
    case "java/lang/String#<init>(Ljava/lang/String;)V": return { type: "host", importName: "strInit" };
    case "java/lang/String#<init>([C)V": return { type: "host", importName: "strInitCharArray" };
    case "java/lang/String#<init>([B)V": return { type: "host", importName: "strInitByteArray" };
    case "java/lang/StringBuilder#<init>([C)V": return { type: "host", importName: "sbInitCharArray" };
    case "java/lang/StringBuffer#<init>([C)V": return { type: "host", importName: "sbInitCharArray" };
    case "java/lang/StringBuilder#<init>(I)V": return { type: "noop" };
    case "java/lang/StringBuffer#<init>(I)V": return { type: "noop" };
    case "java/lang/StringBuilder#<init>()V": return { type: "noop" };
    case "java/lang/StringBuffer#<init>()V": return { type: "noop" };
    case "java/lang/StringBuilder#<init>(Ljava/lang/String;)V": return { type: "host", importName: "sbInitStr" };
    case "java/lang/StringBuffer#<init>(Ljava/lang/String;)V": return { type: "host", importName: "sbInitStr" };
    case "java/lang/Integer#<init>(I)V": return { type: "host", importName: "initBoxInt" };
    case "java/lang/Long#<init>(J)V": return { type: "host", importName: "initBoxLong" };
    case "java/lang/Float#<init>(F)V": return { type: "host", importName: "initBoxFloat" };
    case "java/lang/Double#<init>(D)V": return { type: "host", importName: "initBoxDouble" };
    case "java/util/ArrayList#<init>()V": return { type: "host", importName: "listInit" };
    case "java/util/ArrayList#<init>(I)V": return { type: "host", importName: "listInitCap" };
    case "java/util/ArrayList#<init>(Ljava/util/Collection;)V": return { type: "host", importName: "listInitColl" };
    case "java/util/LinkedList#<init>()V": return { type: "host", importName: "listInit" };
    case "java/util/LinkedList#<init>(Ljava/util/Collection;)V": return { type: "host", importName: "listInitColl" };
    case "java/util/HashMap#<init>()V": return { type: "host", importName: "mapInit" };
    case "java/util/HashMap#<init>(I)V": return { type: "host", importName: "mapInitCap" };
    case "java/util/HashMap#<init>(Ljava/util/Map;)V": return { type: "host", importName: "mapInitColl" };
    case "java/util/LinkedHashMap#<init>()V": return { type: "host", importName: "mapInit" };
    case "java/util/LinkedHashMap#<init>(I)V": return { type: "host", importName: "mapInitCap" };
    case "java/util/LinkedHashMap#<init>(Ljava/util/Map;)V": return { type: "host", importName: "mapInitColl" };
    case "java/util/HashSet#<init>()V": return { type: "host", importName: "setInit" };
    case "java/util/HashSet#<init>(Ljava/util/Collection;)V": return { type: "host", importName: "setInitColl" };
    case "java/util/LinkedHashSet#<init>()V": return { type: "host", importName: "setInit" };
    case "java/util/LinkedHashSet#<init>(Ljava/util/Collection;)V": return { type: "host", importName: "setInitColl" };
    case "java/util/Random#<init>()V": return { type: "host", importName: "randomInit0" };
    case "java/util/Random#<init>(J)V": return { type: "host", importName: "randomInitSeed" };
    case "java/util/StringTokenizer#<init>(Ljava/lang/String;)V": return { type: "host", importName: "tokenizerInit" };
    case "java/util/StringTokenizer#<init>(Ljava/lang/String;Ljava/lang/String;)V": return { type: "host", importName: "tokenizerInitDelims" };
    case "java/util/StringTokenizer#<init>(Ljava/lang/String;Ljava/lang/String;Z)V": return { type: "host", importName: "tokenizerInitDelimsRet" };
    case "java/util/AbstractMap$SimpleEntry#<init>(Ljava/lang/Object;Ljava/lang/Object;)V": return { type: "host", importName: "entryInit" };
    case "java/io/ByteArrayOutputStream#<init>()V": return { type: "host", importName: "baosInit" };
    case "java/io/ByteArrayOutputStream#<init>(I)V": return { type: "host", importName: "baosInitCap" };
    case "java/io/ByteArrayInputStream#<init>([B)V": return { type: "host", importName: "baisInit" };
    case "java/io/ByteArrayInputStream#<init>([BII)V": return { type: "host", importName: "baisInitOff" };
    case "java/io/StringReader#<init>(Ljava/lang/String;)V": return { type: "host", importName: "sreaderInit" };
    case "java/io/StringWriter#<init>()V": return { type: "host", importName: "swriterInit" };
    case "java/io/BufferedReader#<init>(Ljava/io/Reader;)V": return { type: "host", importName: "breaderInit" };
    case "java/io/PrintWriter#<init>(Ljava/io/PrintStream;)V": return { type: "host", importName: "pwriterInitStream" };
    case "java/io/PrintWriter#<init>(Ljava/io/Writer;)V": return { type: "host", importName: "pwriterInitWriter" };
    case "java/math/BigInteger#<init>(Ljava/lang/String;)V": return { type: "host", importName: "bigintInitStr" };
    case "java/math/BigInteger#<init>(J)V": return { type: "host", importName: "bigintInitLong" };
    case "java/net/Socket#<init>()V": return { type: "host", importName: "sockInitEmpty" };
    case "java/net/Socket#<init>(Ljava/lang/String;I)V": return { type: "host", importName: "sockInitHostPort" };
    case "java/net/Socket#<init>(Ljava/net/InetAddress;I)V": return { type: "host", importName: "sockInitAddrPort" };
    case "java/net/Socket#<init>(Ljava/lang/String;ILjava/net/InetAddress;I)V": return { type: "host", importName: "sockInitHostPortBind" };
    case "java/net/Socket#<init>(Ljava/net/InetAddress;ILjava/net/InetAddress;I)V": return { type: "host", importName: "sockInitAddrPortBind" };
    case "java/net/InetSocketAddress#<init>(Ljava/lang/String;I)V": return { type: "host", importName: "isaInitHostPort" };
    case "java/net/InetSocketAddress#<init>(Ljava/net/InetAddress;I)V": return { type: "host", importName: "isaInitAddrPort" };
    case "java/net/InetSocketAddress#<init>(I)V": return { type: "host", importName: "isaInitPort" };
    case "java/net/URLConnection#<init>(Ljava/net/URL;)V": return { type: "host", importName: "urlConnAlloc" };
    case "java/io/File#<init>(Ljava/lang/String;)V": return { type: "host", importName: "fileInitPath" };
    case "java/io/File#<init>(Ljava/lang/String;Ljava/lang/String;)V": return { type: "host", importName: "fileInitParentChild" };
    case "java/io/File#<init>(Ljava/io/File;Ljava/lang/String;)V": return { type: "host", importName: "fileInitParentFileChild" };
    case "java/io/FileInputStream#<init>(Ljava/lang/String;)V": return { type: "host", importName: "fisInitPath" };
    case "java/io/FileInputStream#<init>(Ljava/io/File;)V": return { type: "host", importName: "fisInitFile" };
    case "java/io/FileOutputStream#<init>(Ljava/lang/String;)V": return { type: "host", importName: "fosInitPath" };
    case "java/io/FileOutputStream#<init>(Ljava/lang/String;Z)V": return { type: "host", importName: "fosInitPathAppend" };
    case "java/io/FileOutputStream#<init>(Ljava/io/File;)V": return { type: "host", importName: "fosInitFile" };
    case "java/io/FileOutputStream#<init>(Ljava/io/File;Z)V": return { type: "host", importName: "fosInitFileAppend" };
    case "java/io/RandomAccessFile#<init>(Ljava/lang/String;Ljava/lang/String;)V": return { type: "host", importName: "rafInitPath" };
    case "java/io/RandomAccessFile#<init>(Ljava/io/File;Ljava/lang/String;)V": return { type: "host", importName: "rafInitFile" };
    case "java/net/URL#<init>(Ljava/lang/String;)V": return { type: "host", importName: "urlInitSpec" };
    case "java/net/URL#<init>(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V": return { type: "host", importName: "urlInit3" };
    case "java/net/URL#<init>(Ljava/net/URL;Ljava/lang/String;)V": return { type: "host", importName: "urlInitCtx" };
    case "java/awt/Point#<init>()V": return { type: "host", importName: "pointInit" };
    case "java/awt/Point#<init>(II)V": return { type: "host", importName: "pointInitXY" };
    case "java/awt/Point#<init>(Ljava/awt/Point;)V": return { type: "host", importName: "pointInitPoint" };
    case "java/awt/Dimension#<init>()V": return { type: "host", importName: "dimInit" };
    case "java/awt/Dimension#<init>(II)V": return { type: "host", importName: "dimInitWH" };
    case "java/awt/Dimension#<init>(Ljava/awt/Dimension;)V": return { type: "host", importName: "dimInitDim" };
    case "java/awt/image/BufferedImage#<init>(III)V": return { type: "host", importName: "bufImgInitType" };
    case "java/awt/image/BufferedImage#<init>(IIILjava/awt/image/ColorModel;)V": return { type: "host", importName: "bufImgInitCM" };
    case "java/awt/image/BufferedImage#<init>(IILjava/awt/image/ColorModel;)V": return { type: "host", importName: "bufImgInit" };
    case "java/awt/Canvas#<init>()V": return { type: "noop" };
    case "java/awt/Canvas#<init>(Ljava/awt/GraphicsConfiguration;)V": return { type: "noop" };
    case "java/awt/PointerInfo#<init>(Ljava/awt/Point;I)V": return { type: "host", importName: "ptrInfoInit" };
    case "java/awt/Robot#<init>()V": return { type: "host", importName: "robotInit" };
    case "java/awt/Robot#<init>(Ljava/awt/GraphicsConfiguration;)V": return { type: "host", importName: "robotInitGC" };
    case "java/awt/Color#<init>(I)V": return { type: "host", importName: "colorInit" };
    case "java/awt/Color#<init>(III)V": return { type: "host", importName: "colorInitRGB" };
    case "java/awt/Color#<init>(IIII)V": return { type: "host", importName: "colorInitRGBA" };
    case "java/awt/Color#<init>(FFF)V": return { type: "host", importName: "colorInitF" };
    case "java/awt/Color#<init>(FFFF)V": return { type: "host", importName: "colorInitF4" };
    case "java/awt/Color#<init>(FFFI)V": return { type: "host", importName: "colorInitHSB4" };
    case "java/awt/Color#<init>(IZ)V": return { type: "host", importName: "colorInitHex" };
    case "java/awt/Rectangle#<init>()V": return { type: "host", importName: "rectInit" };
    case "java/awt/Rectangle#<init>(IIII)V": return { type: "host", importName: "rectInit4" };
    case "java/awt/Rectangle#<init>(Ljava/awt/Rectangle;)V": return { type: "host", importName: "rectInitRect" };
    case "java/awt/Rectangle#<init>(Ljava/awt/Point;Ljava/awt/Dimension;)V": return { type: "host", importName: "rectInitPD" };
    case "java/awt/Rectangle#<init>(Ljava/awt/Point;)V": return { type: "host", importName: "rectInitPt" };
    case "java/awt/Rectangle#<init>(Ljava/awt/Dimension;)V": return { type: "host", importName: "rectInitDim" };
    case "java/awt/Insets#<init>(IIII)V": return { type: "host", importName: "insetsInit4" };
    case "java/awt/BorderLayout#<init>()V": return { type: "host", importName: "borderLayoutInit0" };
    case "java/awt/BorderLayout#<init>(II)V": return { type: "host", importName: "borderLayoutInit" };
    case "javax/swing/JOptionPane#<init>()V": return { type: "host", importName: "optPaneInit" };
    case "javax/swing/JOptionPane#<init>(Ljava/lang/Object;)V": return { type: "host", importName: "optPaneInitMsg" };
    case "javax/swing/JOptionPane#<init>(Ljava/lang/Object;I)V": return { type: "host", importName: "optPaneInitMsgType" };
    case "javax/swing/JOptionPane#<init>(Ljava/lang/Object;Ljava/lang/String;I)V": return { type: "host", importName: "optPaneInitMsgTypeT" };
    case "javax/swing/JOptionPane#<init>(Ljava/lang/Object;Ljava/lang/String;IILjavax/swing/Icon;[Ljava/lang/Object;Ljava/lang/Object;)V": return { type: "host", importName: "optPaneInitFull" };
    case "javax/swing/JFileChooser#<init>()V": return { type: "host", importName: "chooserInit" };
    case "javax/swing/JFileChooser#<init>(Ljava/lang/String;)V": return { type: "host", importName: "chooserInitPath" };
    case "javax/swing/JFileChooser#<init>(Ljava/io/File;)V": return { type: "host", importName: "chooserInitFile" };
    case "javax/swing/JFileChooser#<init>(Ljavax/swing/filechooser/FileSystemView;)V": return { type: "host", importName: "chooserInitView" };
    case "javax/swing/filechooser/FileNameExtensionFilter#<init>([Ljava/lang/String;)V": return { type: "host", importName: "fnFilterInit" };
    case "javax/swing/filechooser/FileNameExtensionFilter#<init>(Ljava/lang/String;[Ljava/lang/String;)V": return { type: "host", importName: "fnFilterInitDesc" };
    case "java/awt/geom/AffineTransform#<init>()V": return { type: "host", importName: "affineInit" };
    case "java/awt/geom/AffineTransform#<init>(DDDDDD)V": return { type: "host", importName: "affineInit6D" };
    case "java/awt/geom/AffineTransform#<init>(FFFF)V": return { type: "host", importName: "affineInit4F" };
    case "java/awt/geom/AffineTransform#<init>(DD)V": return { type: "host", importName: "affineInit2D" };
    case "java/awt/geom/AffineTransform#<init>(FF)V": return { type: "host", importName: "affineInit2F" };
    case "java/io/ObjectOutputStream#<init>(Ljava/io/OutputStream;)V": return { type: "host", importName: "oosInit" };
    case "java/io/ObjectInputStream#<init>(Ljava/io/InputStream;)V": return { type: "host", importName: "oisInit" };
    default:
      if (isJdkClass(owner)) return unsupportedOrStub(owner, "<init>", desc, `Constructor ${owner.replace(/\//g, ".")}${desc} is not supported`);
      return unsupportedOrStub(owner, "<init>", desc, `Constructor of missing external class ${owner.replace(/\//g, ".")}${desc}`);
  }
}

// ---------------------------------------------------------------------------
// WASM binary encoding helpers

export function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v);
  return out;
}
export function sleb(n: number | bigint): number[] {
  const out: number[] = [];
  let v = typeof n === "bigint" ? n : BigInt(n);
  let more = true;
  while (more) {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}
export const VT: Record<string, number> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c, func: 0x70 };
export function wasmTypeOf(t: JvmType): string {
  return t.wasm === "void" ? "void" : t.wasm;
}
export function funcTypeBytes(params: string[], results: string[]): number[] {
  return [0x60, ...uleb(params.length), ...params.map((p) => VT[p]), ...uleb(results.length), ...results.map((r) => VT[r])];
}
export function section(id: number, payload: number[]): number[] {
  return [id, ...uleb(payload.length), ...payload];
}
export function vec(items: number[][]): number[] {
  return [...uleb(items.length), ...items.flat()];
}

export const OP = {
  unreachable: 0x00, block: 0x02, loop: 0x03, if_: 0x04, else_: 0x05, end: 0x0b,
  br: 0x0c, br_if: 0x0d, br_table: 0x0e, return_: 0x0f, call: 0x10, call_indirect: 0x11,
  drop: 0x1a, select: 0x1b,
  local_get: 0x20, local_set: 0x21, local_tee: 0x22,
  i32_load: 0x28, i64_load: 0x29, f32_load: 0x2a, f64_load: 0x2b,
  i32_load8_s: 0x2c, i32_load8_u: 0x2d, i32_load16_s: 0x2e, i32_load16_u: 0x2f,
  i64_load8_s: 0x30, i64_load16_s: 0x32, i64_load32_s: 0x34,
  i32_store: 0x36, i64_store: 0x37, f32_store: 0x38, f64_store: 0x39,
  i32_store8: 0x3a, i32_store16: 0x3b,
  memory_size: 0x3f, memory_grow: 0x40,
  i32_const: 0x41, i64_const: 0x42, f32_const: 0x43, f64_const: 0x44,
  i32_eqz: 0x45, i32_eq: 0x46, i32_ne: 0x47, i32_lt_s: 0x48, i32_lt_u: 0x49,
  i32_gt_s: 0x4a, i32_gt_u: 0x4b, i32_le_s: 0x4c, i32_le_u: 0x4d, i32_ge_s: 0x4e, i32_ge_u: 0x4f,
  i64_eqz: 0x50, i64_eq: 0x51, i64_ne: 0x52, i64_lt_s: 0x53, i64_gt_s: 0x55,
  f32_eq: 0x5b, f32_ne: 0x5c, f32_lt: 0x5d, f32_gt: 0x5e, f32_le: 0x5f, f32_ge: 0x60,
  f64_eq: 0x61, f64_ne: 0x62, f64_lt: 0x63, f64_gt: 0x64, f64_le: 0x65, f64_ge: 0x66,
  i32_add: 0x6a, i32_sub: 0x6b, i32_mul: 0x6c, i32_div_s: 0x6d, i32_rem_s: 0x6f,
  i32_and: 0x71, i32_or: 0x72, i32_xor: 0x73, i32_shl: 0x74, i32_shr_s: 0x75, i32_shr_u: 0x76,
  i64_add: 0x7c, i64_sub: 0x7d, i64_mul: 0x7e, i64_div_s: 0x7f, i64_rem_s: 0x81,
  i64_and: 0x83, i64_or: 0x84, i64_xor: 0x85, i64_shl: 0x86, i64_shr_s: 0x87, i64_shr_u: 0x88,
  f32_abs: 0x8b, f32_neg: 0x8c, f32_add: 0x92, f32_sub: 0x93, f32_mul: 0x94, f32_div: 0x95,
  f64_abs: 0x99, f64_neg: 0x9a, f64_add: 0xa0, f64_sub: 0xa1, f64_mul: 0xa2, f64_div: 0xa3,
  f64_sqrt: 0x9f, f64_floor: 0x9c, f64_ceil: 0x9b,
  i32_wrap_i64: 0xa7, i64_extend_i32_s: 0xac, i64_extend_i32_u: 0xad,
  f32_demote_f64: 0xb6, f64_promote_f32: 0xbb,
  i32_reinterpret_f32: 0xbc, i64_reinterpret_f64: 0xbd, f32_reinterpret_i32: 0xbe, f64_reinterpret_i64: 0xbf,
  i32_extend8_s: 0xc0, i32_extend16_s: 0xc1, i64_extend8_s: 0xc2, i64_extend16_s: 0xc3, i64_extend32_s: 0xc4,
  f32_convert_i32_s: 0xb2, f32_convert_i64_s: 0xb4, f64_convert_i32_s: 0xb7, f64_convert_i64_s: 0xb9,
  i32_trunc_f64_s: 0xaa, i64_trunc_f64_s: 0xb0, i64_trunc_f32_s: 0xae,
};
// Correct multi-byte op encodings:
export const TRUNC_SAT = {
  i32_f32_s: [0xfc, 0x00], i32_f64_s: [0xfc, 0x02], i64_f32_s: [0xfc, 0x04], i64_f64_s: [0xfc, 0x06],
};
export const I32_CONST = OP.i32_const, I64_CONST = OP.i64_const;

// ---------------------------------------------------------------------------
// Emitter

export interface TranslateOptions {
  initialPages?: number;
  maxPages?: number;
  /** Convert anyway: unsupported calls become runtime stubs. */
  bestEffort?: boolean;
}

export interface SerialFieldMeta { name: string; tc: string; off: number; transient: boolean }
export interface SerialClassMeta { super: string | null; size: number; fields: SerialFieldMeta[] }

export interface TranslateResult {
  wasm: Uint8Array;
  classNames: string[]; // index = classId offset list for host objToString
  classIdByName: Record<string, number>;
  /** Java-serialization field metadata per class (name -> meta), for the
   *  host's ObjectOutputStream/ObjectInputStream subset. Only classes the
   *  fields/layout machinery knows are present. */
  serialMeta: Record<string, SerialClassMeta>;
  entryKey: string;
  functionCount: number;
  importCount: number;
  heapBase: number;
  warnings: string[];
}

export interface BlockInfo { start: number; instrs: Instruction[]; endIns: Instruction }

export function basicBlocks(method: ClassMethod): { blocks: BlockInfo[]; blockIndexOfOffset: Map<number, number>; offsetToBlock: Map<number, number> } {
  const leaders = new Set<number>([0]);
  const byOffset = new Map(method.instructions.map((i) => [i.offset, i]));
  const terminators = new Set(["ifeq", "ifne", "iflt", "ifge", "ifgt", "ifle", "if_icmpeq", "if_icmpne", "if_icmplt", "if_icmpge", "if_icmpgt", "if_icmple", "if_acmpeq", "if_acmpne", "goto", "goto_w", "tableswitch", "lookupswitch", "ireturn", "lreturn", "freturn", "dreturn", "areturn", "return", "athrow", "ifnull", "ifnonnull", "jsr", "jsr_w"]);
  for (const ins of method.instructions) {
    const t = branchTarget(ins);
    if (t !== null) leaders.add(t);
    if (ins.name === "tableswitch" || ins.name === "lookupswitch") for (const s of switchTargets(ins)) leaders.add(s);
    if (terminators.has(ins.name)) leaders.add(ins.offset + ins.length);
  }
  // Exception ranges/handlers are block boundaries so no block straddles a
  // protected range (landing pads match handlers by block start).
  for (const ex of method.exceptions) { leaders.add(ex.startPc); leaders.add(ex.endPc); leaders.add(ex.handlerPc); }
  const sorted = [...leaders].filter((o) => byOffset.has(o)).sort((a, b) => a - b);
  const blocks: BlockInfo[] = [];
  const blockIndexOfOffset = new Map<number, number>();
  const offsetToBlock = new Map<number, number>();
  sorted.forEach((start, idx) => {
    const instrs: Instruction[] = [];
    let cur: Instruction | undefined = byOffset.get(start);
    let guard = 0;
    while (cur && guard++ < 100000) {
      instrs.push(cur);
      offsetToBlock.set(cur.offset, idx);
      if (terminators.has(cur.name)) break;
      // stop if next is a leader (handled by next block)
      const nextOff = cur.offset + cur.length;
      if (leaders.has(nextOff)) break;
      cur = byOffset.get(nextOff);
    }
    blocks.push({ start, instrs, endIns: instrs[instrs.length - 1] });
    blockIndexOfOffset.set(start, idx);
  });
  return { blocks, blockIndexOfOffset, offsetToBlock };
}

export class Emitter {
  code: number[] = [];
  constructor(
    private ctx: TranslatorContext,
    private coverage: CoverageResult,
    private funcIndexOf: Map<string, number>,
    private typeIndexOf: Map<string, number>,
    private stringPtrOf: Map<string, number>,
    private emptyBufPtr: number,
    private staticAddrOf: (owner: string, name: string, desc: string) => { addr: number; declaring: string } | null,
  ) {}
  b(...xs: number[]) { for (const x of xs) this.code.push(x & 0xff); }
  raw(xs: number[]) { this.code.push(...xs); }

  // locals layout (helper locals after params)
  L_fp = -1; L_pc = -1; L_tmp = -1; L_tmp2 = -1; L_tmp3 = -1; L_ptr = -1; L_ptr2 = -1; L_cls = -1; L_ret = -1; L_tmpI32 = -1;
  L_throwPc = -1; L_exc = -1;

  i32c(v: number) { this.b(I32_CONST); this.raw(sleb(v)); }
  i64c(v: number | bigint) { this.b(I64_CONST); this.raw(sleb(typeof v === "bigint" ? v : BigInt(v))); }
  f32c(v: number) { this.b(OP.f32_const); const buf = new Uint8Array(4); new DataView(buf.buffer).setFloat32(0, v, true); this.raw([...buf]); }
  f64c(v: number) { this.b(OP.f64_const); const buf = new Uint8Array(8); new DataView(buf.buffer).setFloat64(0, v, true); this.raw([...buf]); }
  localGet(i: number) { this.b(OP.local_get); this.raw(uleb(i)); }
  localSet(i: number) { this.b(OP.local_set); this.raw(uleb(i)); }
  localTee(i: number) { this.b(OP.local_tee); this.raw(uleb(i)); }

  /** address of spill slot (leaves i32 addr on stack) */
  slotAddr(slot: number) { this.localGet(this.L_fp); this.i32c(slot * 8); this.b(OP.i32_add); }
  /** store top-of-wasm-stack i64 into slot: expects addr already? Use: slotAddr then value then store */
  storeSlot(slot: number) { /* value already on stack: need addr beneath — handled by callers via storeFromSlot patterns */ void slot; }
  pushSlotValue(slot: number) { // value expr currently must be emitted by caller between addr and store; this helper does addr+load
    this.slotAddr(slot); this.b(OP.i64_load); this.raw(uleb(3)); this.raw(uleb(0));
  }
  loadSlotI64(slot: number) { this.slotAddr(slot); this.b(OP.i64_load); this.raw(uleb(3)); this.raw(uleb(0)); }
  loadSlotI32(slot: number) { this.loadSlotI64(slot); this.b(OP.i32_wrap_i64); }
  loadSlotF32(slot: number) { this.loadSlotI64(slot); this.b(OP.f64_reinterpret_i64); this.b(OP.f32_demote_f64); }
  loadSlotF64(slot: number) { this.loadSlotI64(slot); this.b(OP.f64_reinterpret_i64); }
  /** store i64 value (already on stack) into slot: sequence: slotAddr; <value pre-emitted?> — caller must emit addr FIRST.
      Pattern used everywhere: slotAddr(slot); <emit i64 value expr>; i64.store */
  storeHere() { this.b(OP.i64_store); this.raw(uleb(3)); this.raw(uleb(0)); }
  extendStore(slot: number) { this.slotAddr(slot); this.b(OP.i64_extend_i32_s); this.storeHere(); }

  /** trap if top i32 == 0: consumes value via tee into L_tmpI32 */
  trapIfZero() {
    this.b(OP.block, 0x40);
    this.localGet(this.L_tmpI32); this.b(OP.i32_eqz); this.b(OP.br_if, 0); this.b(OP.unreachable);
    this.b(OP.end);
  }
  trapIfNotZero() {
    this.b(OP.block, 0x40);
    this.localGet(this.L_tmpI32); this.b(OP.i32_eqz); this.b(OP.if_, 0x40); this.b(OP.end); this.b(OP.else_); this.b(OP.unreachable); this.b(OP.end);
    // Simpler equivalent is used inline where needed; this helper unused in favor of explicit sequences.
  }

  emitCallImport(name: string) { this.b(OP.call); this.raw(uleb(hostImportIndex(name))); }
}

export function wasmFuncType(md: MethodDescriptor, isStatic: boolean, isClinit = false): { params: string[]; results: string[] } {
  void isClinit;
  const params: string[] = [];
  if (!isStatic) params.push("i32");
  for (const p of md.params) params.push(wasmTypeOf(p));
  const results = md.returns.kind === "void" ? [] : [wasmTypeOf(md.returns)];
  return { params, results };
}

export function typeKey(params: string[], results: string[]) { return `${params.join(",")}->${results.join(",")}`; }

// main translation entry
export function translateToWasm(
  ctx: TranslatorContext,
  coverage: CoverageResult,
  entryClass: string,
  entryName = "main",
  entryDesc = "([Ljava/lang/String;)V",
  options: TranslateOptions = {}
): TranslateResult {
  const prevBestEffort = bestEffortMode;
  setBestEffort(!!options.bestEffort, null, null, null);
  try {
    return translateToWasmInner(ctx, coverage, entryClass, entryName, entryDesc, options);
  } finally {
    setBestEffort(prevBestEffort, null, null, null);
  }
}

function translateToWasmInner(
  ctx: TranslatorContext,
  coverage: CoverageResult,
  entryClass: string,
  entryName = "main",
  entryDesc = "([Ljava/lang/String;)V",
  options: TranslateOptions = {}
): TranslateResult {
  if (!coverage.ok) throw new Error("Translation blocked by coverage errors: " + coverage.reasons.slice(0, 3).map((r) => `${r.where}: ${r.reason}`).join("; "));
  finalizeClassIds(ctx);

  const classNamesById = new Map<number, string>();
  for (const [name, id] of ctx.classIds) classNamesById.set(id, name);

  // -- string interning -----------------------------------------------------
  const encoder = new TextEncoder();
  const stringPtrOf = new Map<string, number>();
  let strCursor = STRINGS_BASE;
  const intern = (s: string): number => {
    let p = stringPtrOf.get(s);
    if (p !== undefined) return p;
    const bytes = encoder.encode(s);
    const objSize = alignUp(12 + 4 + bytes.length, 8);
    p = strCursor;
    stringPtrOf.set(s, p);
    strCursor += objSize;
    return p;
  };
  intern("");
  intern("null");
  for (const s of coverage.stringConstants) intern(s);
  // ConstantValue strings in reachable classes
  for (const cname of coverage.reachableClasses) {
    const cf = ctx.classes.get(cname);
    if (!cf) continue;
    for (const f of cf.fields) if (typeof f.constantValue === "string") intern(f.constantValue);
  }
  const emptyBufPtr = (stringPtrOf.get("") ?? STRINGS_BASE) + 8;

  // Singleton built-in exception objects live right after the string area.
  const excPtrOf = new Map<string, number>();
  for (const bn of BUILTIN_EXCEPTIONS) {
    excPtrOf.set(bn, strCursor);
    strCursor += 16;
  }

  // Fabricated pseudo-class statics (BigInteger.ZERO/ONE/TEN): zero-filled
  // objects whose host side-state defaults lazily on first use.
  const pseudoStaticPtrOf = new Map<string, number>();
  for (const key of ["java/math/BigInteger.ZERO", "java/math/BigInteger.ONE", "java/math/BigInteger.TEN"]) {
    pseudoStaticPtrOf.set(key, strCursor);
    strCursor += 16;
  }
  // BorderLayout constraint strings (NORTH="North", ...): written as real
  // interned String objects in the data section below.
  for (const [key, value] of Object.entries(PSEUDO_STRING_STATICS)) {
    pseudoStaticPtrOf.set(key, strCursor);
    const bufLen = 4 + new TextEncoder().encode(value).length;
    strCursor += alignUp(12 + alignUp(bufLen, 4), 8);
  }

  // -- static area ----------------------------------------------------------
  const sortedClasses = [...ctx.classes.keys()].sort();
  let staticCursor = alignUp(strCursor, 8);
  const staticBaseOf = new Map<string, number>();
  for (const cname of sortedClasses) {
    staticBaseOf.set(cname, staticCursor);
    staticCursor += getLayout(ctx, cname).staticSize;
  }
  // Absent classes referenced during assessment (best-effort scratch statics
  // assigned by findField) get bases too, sized by their final layouts.
  for (const cname of [...ctx.referencedClasses].sort()) {
    if (staticBaseOf.has(cname)) continue;
    const lay = getLayout(ctx, cname);
    if (lay.staticSize > 0) {
      staticBaseOf.set(cname, staticCursor);
      staticCursor += lay.staticSize;
    }
  }
  const stackBase = alignUp(staticCursor, 4096);
  const heapBase = alignUp(stackBase + 1024 * 1024, 65536);

  const staticAddrOf = (owner: string, name: string, desc: string) => {
    const holder = findField(ctx, owner, name, desc, true);
    if (!holder) return null;
    const base = staticBaseOf.get(holder.declaring);
    if (base === undefined) return null;
    return { addr: base + holder.field.offset, declaring: holder.declaring };
  };

  // -- function table assignment --------------------------------------------
  const methodEntries = [...coverage.reachable.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  const funcIndexOf = new Map<string, number>();
  const importBase = HOST_IMPORTS.length;
  methodEntries.forEach((e, i) => funcIndexOf.set(e.key, importBase + i));
  const tableIndexOf = new Map<string, number>();
  methodEntries.forEach((e, i) => tableIndexOf.set(e.key, i));
  const runFuncIdx = importBase + methodEntries.length;
  const totalFuncs = methodEntries.length + 1;

  // types
  const typeIndexOf = new Map<string, number>();
  const typeList: { params: string[]; results: string[] }[] = [];
  const internType = (params: string[], results: string[]) => {
    const k = typeKey(params, results);
    let idx = typeIndexOf.get(k);
    if (idx === undefined) { idx = typeList.length; typeIndexOf.set(k, idx); typeList.push({ params, results }); }
    return idx;
  };
  for (const h of HOST_IMPORTS) internType(h.params, h.results);
  for (const e of methodEntries) {
    const md = parseMethodDescriptor(e.method.descriptor);
    const isStatic = e.method.name === "<clinit>" ? true : (e.method.access & ACC_STATIC) !== 0;
    const ft = wasmFuncType(md, isStatic, e.method.name === "<clinit>");
    internType(ft.params, ft.results);
  }
  internType([], []); // run

  const initialPages = options.initialPages ?? Math.max(2, Math.ceil(heapBase / 65536) + 4);
  const maxPages = options.maxPages ?? 1024;

  const pseudoIntStatics = new Map(Object.entries(PSEUDO_INT_STATICS));
  const emitter = new Emitter(ctx, coverage, funcIndexOf, typeIndexOf, stringPtrOf, emptyBufPtr, staticAddrOf);
  const funcBodies: number[][] = [];
  // (function bodies emitted after helpers defined below via emitModule closure)
  const built = buildModule({
    ctx, coverage, emitter, funcIndexOf, tableIndexOf, typeIndexOf, internType, typeList,
    methodEntries, runFuncIdx, totalFuncs, importBase, entryClass, entryName, entryDesc,
    stringPtrOf, excPtrOf, pseudoStaticPtrOf, pseudoIntStatics, emptyBufPtr, staticAddrOf, staticBaseOf, heapBase, stackBase, initialPages, maxPages,
    classNamesById,
  });
  funcBodies.push(...built.bodies);

  const wasm = new Uint8Array(built.bytes);
  // validate eagerly
  try { new WebAssembly.Module(wasm); } catch (err) {
    throw new Error(`Generated module failed validation: ${err instanceof Error ? err.message : String(err)}`);
  }

  const classNames: string[] = [];
  const maxId = Math.max(...[...classNamesById.keys()], 0);
  for (let i = 0; i <= maxId; i++) classNames[i] = classNamesById.get(i) ?? "";
  // Serialization metadata: per-class serializable (non-static) fields with
  // heap offsets + typecodes, superclass chain link, and instance size.
  const serialMeta: Record<string, SerialClassMeta> = {};
  for (const cname of ctx.classIds.keys()) {
    if (cname.startsWith("[")) continue;
    const layout = getLayout(ctx, cname);
    const fields: SerialFieldMeta[] = [];
    const isPseudoValue = !ctx.classes.has(cname) && PSEUDO_FIELDS[cname] !== undefined;
    if (isPseudoValue) {
      for (const f of layout.fields.values()) {
        fields.push({ name: f.name, tc: f.descriptor, off: f.offset, transient: false });
      }
    } else if (ctx.classes.has(cname)) {
      // Own declared instance fields only; the host flattens the hierarchy
      // (superclass-first) via the `super` links, mirroring the nested
      // classdesc structure of the Java serialization stream format.
      const cf = ctx.classes.get(cname)!;
      for (const fld of cf.fields) {
        if ((fld.access & ACC_STATIC) !== 0) continue;
        const fl = layout.fields.get(`${fld.name}:${fld.descriptor}`);
        if (!fl) continue;
        fields.push({
          name: fld.name, tc: fld.descriptor, off: fl.offset,
          transient: (fld.access & 0x0080) !== 0,
        });
      }
    } else {
      continue;
    }
    const sup = ctx.classes.get(cname)?.superClass ?? (PSEUDO_SUPER[cname] ?? [])[0] ?? null;
    serialMeta[cname] = { super: sup === "java/lang/Object" ? null : sup, size: layout.instanceSize, fields };
  }
  return {
    wasm,
    classNames,
    classIdByName: Object.fromEntries(ctx.classIds),
    serialMeta,
    entryKey: coverage.entryKey,
    functionCount: totalFuncs,
    importCount: HOST_IMPORTS.length,
    heapBase,
    warnings: [...built.warnings],
  };
}

export interface BuildArgs {
  ctx: TranslatorContext;
  coverage: CoverageResult;
  emitter: Emitter;
  funcIndexOf: Map<string, number>;
  tableIndexOf: Map<string, number>;
  typeIndexOf: Map<string, number>;
  internType: (p: string[], r: string[]) => number;
  typeList: { params: string[]; results: string[] }[];
  methodEntries: MethodEntry[];
  runFuncIdx: number;
  totalFuncs: number;
  importBase: number;
  entryClass: string; entryName: string; entryDesc: string;
  stringPtrOf: Map<string, number>;
  excPtrOf: Map<string, number>;
  pseudoStaticPtrOf: Map<string, number>;
  pseudoIntStatics: Map<string, number>;
  emptyBufPtr: number;
  staticAddrOf: (o: string, n: string, d: string) => { addr: number; declaring: string } | null;
  staticBaseOf: Map<string, number>;
  heapBase: number;
  stackBase: number;
  initialPages: number; maxPages: number;
  classNamesById: Map<number, string>;
}

function buildModule(args: BuildArgs): { bytes: number[]; bodies: number[][]; warnings: string[] } {
  const { ctx, coverage, emitter, funcIndexOf, typeIndexOf, internType, methodEntries, runFuncIdx, importBase } = args;
  const warnings: string[] = [...coverage.warnings];
  const usedImports = coverage.usedImports;
  // ensure imports used by dispatch groups etc. — emitter records more; we include all HOST_IMPORTS to keep indices stable.
  void usedImports;

  const bytes: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

  // Type section
  bytes.push(...section(1, vec(args.typeList.map((t) => funcTypeBytes(t.params, t.results)))));

  // Import section (env.*)
  {
    const items = HOST_IMPORTS.map((h) => {
      const nameBytes = [...new TextEncoder().encode(h.name)];
      const modBytes = [...new TextEncoder().encode("env")];
      return [
        ...uleb(modBytes.length), ...modBytes,
        ...uleb(nameBytes.length), ...nameBytes,
        0x00, ...uleb(typeIndexOf.get(typeKey(h.params, h.results))!),
      ];
    });
    bytes.push(...section(2, vec(items)));
  }

  // Function section
  {
    const typeIdxs = methodEntries.map((e) => {
      const md = parseMethodDescriptor(e.method.descriptor);
      const isStatic = e.method.name === "<clinit>" ? true : (e.method.access & ACC_STATIC) !== 0;
      const ft = wasmFuncType(md, isStatic);
      return typeIndexOf.get(typeKey(ft.params, ft.results))!;
    });
    typeIdxs.push(typeIndexOf.get(typeKey([], []))!); // run
    bytes.push(...section(3, vec(typeIdxs.map((i) => uleb(i)))));
  }

  // Table section
  bytes.push(...section(4, vec([[0x70, 0x00, ...uleb(args.totalFuncs)]])));

  // Memory section
  bytes.push(...section(5, vec([[0x01, ...uleb(args.initialPages), ...uleb(args.maxPages)]])));

  // Export section
  {
    const exp = (name: string, kind: number, idx: number) => {
      const nb = [...new TextEncoder().encode(name)];
      return [...uleb(nb.length), ...nb, kind, ...uleb(idx)];
    };
    bytes.push(...section(7, vec([
      exp("memory", 0x02, 0),
      exp("run", 0x00, runFuncIdx),
      exp("main", 0x00, runFuncIdx),
    ])));
  }

  // Element section
  {
    const elems = uleb(args.totalFuncs).length ? funcIndexOf.size + 1 : 0;
    void elems;
    const indices: number[] = [];
    for (let i = 0; i < args.totalFuncs; i++) indices.push(args.importBase + i);
    const seg = [0x00, 0x41, 0x00, 0x0b, ...uleb(indices.length), ...indices.flatMap((i) => uleb(i))];
    bytes.push(...section(9, vec([seg])));
  }

  // Code section (bodies emitted by emitFunction below)
  const bodies: number[][] = [];
  for (const e of methodEntries) {
    const body = emitFunction(args, e);
    bodies.push(body);
  }
  bodies.push(emitRunFunction(args));
  {
    const items = bodies.map((b) => [...uleb(b.length), ...b]);
    bytes.push(...section(10, vec(items)));
  }

  // Data section: dummy stream objects, strings, statics
  {
    const segments: number[][] = [];
    // bytes 0..32: zeroed stack/heap cells (overwritten below) + stream object headers at 8/16/24
    const img = new Uint8Array(32);
    const iv = new DataView(img.buffer);
    iv.setInt32(8, CLASS_IDS.PRINT_STREAM, true);
    iv.setInt32(16, CLASS_IDS.PRINT_STREAM, true);
    iv.setInt32(24, CLASS_IDS.PRINT_STREAM_IN, true);
    segments.push([0x00, 0x41, 0x00, 0x0b, ...uleb(img.length), ...img]);

    const enc = new TextEncoder();
    for (const [s, ptr] of args.stringPtrOf) {
      const bufBytes = enc.encode(s);
      const bufLen = 4 + bufBytes.length;
      const bufSize = alignUp(bufLen, 4);
      const objSize = alignUp(12 + bufSize, 8);
      const img2 = new Uint8Array(objSize);
      const dv2 = new DataView(img2.buffer);
      dv2.setInt32(0, CLASS_IDS.STRING, true);
      dv2.setInt32(4, ptr + 8, true);
      dv2.setInt32(8, bufBytes.length, true);
      img2.set(bufBytes, 12);
      segments.push([0x00, 0x41, ...sleb(ptr), 0x0b, ...uleb(img2.length), ...img2]);
    }
    for (const [ename, ptr] of args.excPtrOf) {
      const img3 = new Uint8Array(16);
      const dv4 = new DataView(img3.buffer);
      dv4.setInt32(0, classIdOf(args.ctx, ename), true);
      dv4.setInt32(4, 0, true); // message = null
      segments.push([0x00, 0x41, ...sleb(ptr), 0x0b, ...uleb(img3.length), ...img3]);
    }
    for (const [key, ptr] of args.pseudoStaticPtrOf) {
      const stringValue = PSEUDO_STRING_STATICS[key];
      if (stringValue !== undefined) {
        // Real interned String image (same layout as stringPtrOf entries).
        const bufBytes = enc.encode(stringValue);
        const bufSize = alignUp(4 + bufBytes.length, 4);
        const objSize = alignUp(12 + bufSize, 8);
        const imgS = new Uint8Array(objSize);
        const dvS = new DataView(imgS.buffer);
        dvS.setInt32(0, CLASS_IDS.STRING, true);
        dvS.setInt32(4, ptr + 8, true);
        dvS.setInt32(8, bufBytes.length, true);
        imgS.set(bufBytes, 12);
        segments.push([0x00, 0x41, ...sleb(ptr), 0x0b, ...uleb(imgS.length), ...imgS]);
        continue;
      }
      const owner = key.slice(0, key.lastIndexOf("."));
      const imgP = new Uint8Array(16);
      new DataView(imgP.buffer).setInt32(0, classIdOf(args.ctx, owner), true);
      if (key.endsWith(".ONE")) new DataView(imgP.buffer).setBigInt64(8, 1n, true);
      else if (key.endsWith(".TEN")) new DataView(imgP.buffer).setBigInt64(8, 10n, true);
      segments.push([0x00, 0x41, ...sleb(ptr), 0x0b, ...uleb(imgP.length), ...imgP]);
    }
    // statics with ConstantValue initializers
    for (const cname of coverage.reachableClasses) {
      const cf = ctx.classes.get(cname);
      const base = args.staticBaseOf.get(cname);
      if (!cf || base === undefined) continue;
      const layout = getLayout(ctx, cname);
      for (const f of cf.fields) {
        if ((f.access & ACC_STATIC) === 0 || f.constantValue === null) continue;
        const fl = layout.statics.get(`${f.name}:${f.descriptor}`);
        if (!fl) continue;
        const addr = base + fl.offset;
        const t = fl.type;
        let data: number[] = [];
        const dv3 = new DataView(new ArrayBuffer(8));
        if (t.kind === "long" && typeof f.constantValue === "bigint") { dv3.setBigInt64(0, f.constantValue, true); data = [...new Uint8Array(dv3.buffer)]; }
        else if (t.kind === "double" && typeof f.constantValue === "number") { dv3.setFloat64(0, f.constantValue, true); data = [...new Uint8Array(dv3.buffer)]; }
        else if (t.kind === "float" && typeof f.constantValue === "number") { dv3.setFloat32(0, f.constantValue, true); data = [...new Uint8Array(dv3.buffer).subarray(0, 4)]; }
        else if (t.kind === "ref" && typeof f.constantValue === "string") {
          const p = args.stringPtrOf.get(f.constantValue);
          if (p === undefined) continue;
          dv3.setInt32(0, p, true); data = [...new Uint8Array(dv3.buffer).subarray(0, 4)];
          // note: layout above puts strings base 1024; ptr stored absolute ✓
        } else if (typeof f.constantValue === "number") { dv3.setInt32(0, f.constantValue | 0, true); data = [...new Uint8Array(dv3.buffer).subarray(0, 4)]; }
        else if (typeof f.constantValue === "bigint") { dv3.setBigInt64(0, f.constantValue, true); data = [...new Uint8Array(dv3.buffer)]; }
        if (data.length) segments.push([0x00, 0x41, ...sleb(addr), 0x0b, ...uleb(data.length), ...data]);
      }
    }
    // initial stack pointer cell (addr 0) = stackBase
    const spImg = new Uint8Array(4);
    new DataView(spImg.buffer).setInt32(0, args.stackBase, true);
    segments.push([0x00, 0x41, 0x00, 0x0b, ...uleb(4), ...spImg]);
    // heap pointer cell initial value: data segment at 4
    const heapImg = new Uint8Array(4);
    new DataView(heapImg.buffer).setInt32(0, args.heapBase, true);
    segments.push([0x00, 0x41, 0x04, 0x0b, ...uleb(4), ...heapImg]);
    bytes.push(...section(11, vec(segments)));
  }

  void emitter; void internType; void importBase;
  return { bytes, bodies, warnings };
}

// ---------------------------------------------------------------------------
// Function emission (the meat)

function emitRunFunction(args: BuildArgs): number[] {
  const { emitter: em, ctx, coverage, funcIndexOf } = args;
  em.code = [];
  // locals: none needed beyond params (none)
  const code: number[] = [];
  const w = (xs: number[]) => code.push(...xs);
  // call clinits in hierarchy order (superclass depth asc, then name)
  const clinitClasses = [...coverage.reachableClasses]
    .filter((c) => ctx.classes.get(c)?.methods.some((m) => m.name === "<clinit>"))
    .sort((a, b) => (superChain(ctx, a).length - superChain(ctx, b).length) || (a < b ? -1 : 1));
  // Uncaught-exception reporting: print the pending exception (if any) via the
  // host and clear the cell. After a <clinit> failure, abort before main.
  const excBytes = (abort: boolean): number[] => [
    OP.i32_const, ...sleb(EXC_CELL), OP.i32_load, 2, 0,
    OP.if_, 0x40,
    OP.i32_const, ...sleb(EXC_CELL), OP.i32_load, 2, 0,
    OP.call, ...uleb(hostImportIndex("objPrintStackTrace")),
    OP.i32_const, ...sleb(EXC_CELL), OP.i32_const, 0, OP.i32_store, 2, 0,
    ...(abort ? [OP.return_] : []),
    OP.end,
  ];
  for (const cname of clinitClasses) {
    const k = methodKey(cname, "<clinit>", "()V");
    const idx = funcIndexOf.get(k);
    if (idx !== undefined) { w([OP.call, ...uleb(idx)]); w(excBytes(true)); }
  }
  // emptyStringArray + call main
  w([OP.call, ...uleb(hostImportIndex("emptyStringArray"))]);
  const entryIdx = funcIndexOf.get(coverage.entryKey);
  if (entryIdx === undefined) throw new Error("Entry function missing");
  w([OP.call, ...uleb(entryIdx)]);
  w(excBytes(false));
  w([OP.end]);
  const body = [...uleb(0), ...code]; // 0 local decls
  return body;
}

