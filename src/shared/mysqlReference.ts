// A reference of MySQL / MariaDB functions for the editor's autocomplete: the signature and a one-line
// description of each. One function per line: NAME|arguments|description. Arguments after " [" are optional,
// and only the ones before it become snippet placeholders.

const FUNCTIONS = `
ASCII|str|Numeric code of the first character
BIN|N|Binary string of a number
BIT_LENGTH|str|Length in bits
CAST|expr AS type|Converts a value to a type
CHAR|N1, N2, ...|String made of the given character codes
CHAR_LENGTH|str|Length in characters
CHARSET|str|Character set of a string
COLLATION|str|Collation of a string
CONCAT|str1, str2, ...|Joins strings; NULL if any argument is NULL
CONCAT_WS|separator, str1, str2, ...|Joins strings with a separator, skipping NULLs
CONVERT|expr, type|Converts a value to a type (CONVERT(expr USING charset) changes the character set)
ELT|N, str1, str2, ...|The Nth string of the list
FIELD|str, str1, str2, ...|Position of str in the list (0 if none)
FIND_IN_SET|str, strlist|Position of str in a comma-separated list
FORMAT|number, decimals [, locale]|Number with thousands separators, rounded to decimals
FROM_BASE64|str|Decodes a base64 string
HEX|value|Hexadecimal string of a number or string
INSERT|str, pos, len, newstr|Replaces a substring at a position
INSTR|str, substr|Position of the first occurrence of substr (0 if none)
LEFT|str, len|Leftmost len characters
LENGTH|str|Length in bytes
LOAD_FILE|file_name|Reads a file on the server as a string
LOCATE|substr, str [, pos]|Position of substr in str, optionally searching from pos
LOWER|str|Converts to lower case
LPAD|str, len, padstr|Pads on the left to len characters
LTRIM|str|Removes leading spaces
OCT|N|Octal string of a number
ORD|str|Code of the first character (multi-byte aware)
QUOTE|str|Escapes a string for use in an SQL statement
REGEXP_INSTR|expr, pattern [, pos, occurrence, return_option, match_type]|Position of a regular expression match
REGEXP_LIKE|expr, pattern [, match_type]|1 if expr matches the regular expression
REGEXP_REPLACE|expr, pattern, repl [, pos, occurrence, match_type]|Replaces matches of a regular expression
REGEXP_SUBSTR|expr, pattern [, pos, occurrence, match_type]|The substring that matches a regular expression
REPEAT|str, count|Repeats a string count times
REPLACE|str, from_str, to_str|Replaces every occurrence of from_str
REVERSE|str|Reverses the characters
RIGHT|str, len|Rightmost len characters
RPAD|str, len, padstr|Pads on the right to len characters
RTRIM|str|Removes trailing spaces
SOUNDEX|str|Soundex code of a string
SPACE|N|String of N spaces
STRCMP|str1, str2|0 if equal, -1 or 1 otherwise
SUBSTR|str, pos [, len]|Substring from pos (1-based); same as SUBSTRING
SUBSTRING|str, pos [, len]|Substring from pos (1-based)
SUBSTRING_INDEX|str, delim, count|Part of str before count occurrences of delim (negative: counted from the end)
TO_BASE64|str|Base64-encodes a string
TRIM|str|Removes leading and trailing spaces (TRIM(LEADING | TRAILING | BOTH x FROM str) removes x)
UNHEX|str|Bytes from a hexadecimal string
UPPER|str|Converts to upper case

ABS|X|Absolute value
ACOS|X|Arc cosine
ASIN|X|Arc sine
ATAN|X|Arc tangent
ATAN2|Y, X|Arc tangent of Y / X using the signs to pick the quadrant
CEIL|X|Smallest integer not less than X
CEILING|X|Smallest integer not less than X
CONV|N, from_base, to_base|Converts a number between bases
COS|X|Cosine
COT|X|Cotangent
CRC32|expr|Cyclic redundancy check value
DEGREES|X|Radians to degrees
EXP|X|e raised to the power X
FLOOR|X|Largest integer not greater than X
GREATEST|value1, value2, ...|Largest argument
LEAST|value1, value2, ...|Smallest argument
LN|X|Natural logarithm
LOG|X|Natural logarithm (LOG(B, X) uses base B)
LOG10|X|Base-10 logarithm
LOG2|X|Base-2 logarithm
MOD|N, M|Remainder of N / M
PI||The value of pi
POW|X, Y|X raised to the power Y
POWER|X, Y|X raised to the power Y
RADIANS|X|Degrees to radians
RAND||Random number from 0 up to 1 (RAND(N) uses a seed)
ROUND|X [, D]|Rounds to D decimals (0 by default)
SIGN|X|-1, 0 or 1
SIN|X|Sine
SQRT|X|Square root
TAN|X|Tangent
TRUNCATE|X, D|Cuts X to D decimals without rounding

ANY_VALUE|expr|Value from any row of a group (silences ONLY_FULL_GROUP_BY)
AVG|expr|Average of the values (AVG(DISTINCT expr) ignores duplicates)
BIT_AND|expr|Bitwise AND of the values
BIT_OR|expr|Bitwise OR of the values
BIT_XOR|expr|Bitwise XOR of the values
COUNT|*|Number of rows; COUNT(expr) skips NULLs, COUNT(DISTINCT expr) counts distinct values
GROUP_CONCAT|expr|Joins the values of a group into one string (add ORDER BY and SEPARATOR inside)
JSON_ARRAYAGG|expr|Collects the values of a group into a JSON array
JSON_OBJECTAGG|key, value|Collects key/value pairs of a group into a JSON object
MAX|expr|Largest value
MIN|expr|Smallest value
STD|expr|Population standard deviation
STDDEV_POP|expr|Population standard deviation
STDDEV_SAMP|expr|Sample standard deviation
SUM|expr|Sum of the values
VAR_POP|expr|Population variance
VAR_SAMP|expr|Sample variance
VARIANCE|expr|Population variance

CUME_DIST||Cumulative distribution of the row in its partition (use with OVER)
DENSE_RANK||Rank without gaps for ties (use with OVER)
FIRST_VALUE|expr|Value from the first row of the window frame (use with OVER)
LAG|expr [, N [, default]]|Value from N rows before the current row (use with OVER)
LAST_VALUE|expr|Value from the last row of the window frame (use with OVER)
LEAD|expr [, N [, default]]|Value from N rows after the current row (use with OVER)
NTH_VALUE|expr, N|Value from the Nth row of the window frame (use with OVER)
NTILE|N|Divides the partition into N buckets (use with OVER)
PERCENT_RANK||Relative rank from 0 to 1 (use with OVER)
RANK||Rank with gaps for ties (use with OVER)
ROW_NUMBER||Sequence number of the row in its partition (use with OVER)

ADDDATE|date, INTERVAL expr unit|Adds an interval to a date (ADDDATE(date, days) adds days)
ADDTIME|expr1, expr2|Adds a time value to a time or datetime
CONVERT_TZ|dt, from_tz, to_tz|Converts a datetime between time zones
CURDATE||Current date
CURRENT_DATE||Current date
CURRENT_TIMESTAMP||Current date and time
CURTIME||Current time
DATE|expr|Date part of a date or datetime
DATE_ADD|date, INTERVAL expr unit|Adds an interval to a date
DATE_FORMAT|date, format|Formats a date with specifiers such as %Y-%m-%d %H:%i:%s
DATE_SUB|date, INTERVAL expr unit|Subtracts an interval from a date
DATEDIFF|expr1, expr2|Days between two dates (expr1 - expr2)
DAY|date|Day of the month
DAYNAME|date|Name of the weekday
DAYOFMONTH|date|Day of the month
DAYOFWEEK|date|Weekday index (1 = Sunday)
DAYOFYEAR|date|Day of the year
EXTRACT|unit FROM date|Extracts a part of a date or time
FROM_DAYS|N|Date from a day number
FROM_UNIXTIME|unix_timestamp [, format]|Datetime from a Unix timestamp
HOUR|time|Hour of a time
LAST_DAY|date|Last day of the month of a date
MAKEDATE|year, dayofyear|Date from a year and a day of the year
MAKETIME|hour, minute, second|Time from its parts
MICROSECOND|expr|Microseconds of a time or datetime
MINUTE|time|Minute of a time
MONTH|date|Month of a date (1 to 12)
MONTHNAME|date|Name of the month
NOW||Current date and time
PERIOD_ADD|P, N|Adds N months to a period (YYYYMM)
PERIOD_DIFF|P1, P2|Months between two periods (YYYYMM)
QUARTER|date|Quarter of the year (1 to 4)
SEC_TO_TIME|seconds|Time from a number of seconds
SECOND|time|Second of a time
STR_TO_DATE|str, format|Parses a string into a date using a format
SUBDATE|date, INTERVAL expr unit|Subtracts an interval from a date
SUBTIME|expr1, expr2|Subtracts a time value
SYSDATE||Time at which the function runs (not when the statement started)
TIME|expr|Time part of a datetime
TIME_FORMAT|time, format|Formats a time with specifiers such as %H:%i:%s
TIME_TO_SEC|time|Seconds in a time
TIMEDIFF|expr1, expr2|Difference between two times
TIMESTAMP|expr [, time]|Datetime from a date (plus an optional time)
TIMESTAMPADD|unit, interval, datetime|Adds an interval in the given unit
TIMESTAMPDIFF|unit, datetime1, datetime2|datetime2 - datetime1 in the given unit
TO_DAYS|date|Days since year 0
TO_SECONDS|expr|Seconds since year 0
UNIX_TIMESTAMP||Seconds since 1970-01-01 UTC (UNIX_TIMESTAMP(date) converts a date)
UTC_DATE||Current UTC date
UTC_TIME||Current UTC time
UTC_TIMESTAMP||Current UTC date and time
WEEK|date [, mode]|Week number of the year
WEEKDAY|date|Weekday index (0 = Monday)
WEEKOFYEAR|date|Calendar week (1 to 53)
YEAR|date|Year of a date
YEARWEEK|date [, mode]|Year and week number

COALESCE|value1, value2, ...|First argument that is not NULL
IF|expr, then, else|then if expr is true, otherwise else
IFNULL|expr1, expr2|expr1, or expr2 when expr1 is NULL
ISNULL|expr|1 if expr is NULL, otherwise 0
NULLIF|expr1, expr2|NULL if the two are equal, otherwise expr1

JSON_ARRAY|val1, val2, ...|Builds a JSON array
JSON_CONTAINS|target, candidate [, path]|1 if the candidate document is inside the target
JSON_CONTAINS_PATH|json_doc, one_or_all, path [, path ...]|1 if the document has data at the path(s)
JSON_DEPTH|json_doc|Maximum depth of a JSON document
JSON_EXTRACT|json_doc, path [, path ...]|Value at a path (the -> operator)
JSON_INSERT|json_doc, path, val [, path, val ...]|Adds values where the path does not exist yet
JSON_KEYS|json_doc [, path]|Keys of a JSON object as an array
JSON_LENGTH|json_doc [, path]|Number of elements
JSON_MERGE_PATCH|json_doc, json_doc [, json_doc ...]|Merges documents (later values replace earlier ones)
JSON_OBJECT|key, val [, key, val ...]|Builds a JSON object
JSON_OVERLAPS|json_doc1, json_doc2|1 if the two documents share a key/value pair or array element
JSON_PRETTY|json_val|Formats a JSON value for reading
JSON_QUOTE|string|Quotes a string as a JSON value
JSON_REMOVE|json_doc, path [, path ...]|Removes data at the path(s)
JSON_REPLACE|json_doc, path, val [, path, val ...]|Replaces values that already exist
JSON_SEARCH|json_doc, one_or_all, search_str|Path of a string inside a JSON document
JSON_SET|json_doc, path, val [, path, val ...]|Inserts or replaces values
JSON_TABLE|expr, path COLUMNS (...)|Turns JSON data into a relational table (use in FROM)
JSON_TYPE|json_val|Type of a JSON value
JSON_UNQUOTE|json_val|Removes the quotes of a JSON string (the ->> operator)
JSON_VALID|val|1 if the value is valid JSON

AES_DECRYPT|crypt_str, key_str|Decrypts an AES-encrypted string
AES_ENCRYPT|str, key_str|Encrypts a string with AES
BENCHMARK|count, expr|Runs an expression count times
BIN_TO_UUID|binary_uuid [, swap_flag]|UUID string from its 16-byte form
COMPRESS|string|Compresses a string
CONNECTION_ID||Connection id of the session
CURRENT_USER||Account the server authenticated the session as
DATABASE||Name of the current database
FOUND_ROWS||Rows the last SELECT SQL_CALC_FOUND_ROWS would have returned (deprecated)
GET_LOCK|str, timeout|Takes a named lock
INET_ATON|expr|Integer from an IPv4 address
INET_NTOA|expr|IPv4 address from an integer
INET6_ATON|expr|Binary form of an IPv4 or IPv6 address
INET6_NTOA|expr|IPv4 or IPv6 address from its binary form
IS_FREE_LOCK|str|1 if a named lock is free
LAST_INSERT_ID||Id generated by the last INSERT into an AUTO_INCREMENT column
MD5|str|MD5 hash as 32 hexadecimal characters
RELEASE_LOCK|str|Releases a named lock
ROW_COUNT||Rows changed by the previous statement
SHA1|str|SHA-1 hash as 40 hexadecimal characters
SHA2|str, hash_length|SHA-2 hash (224, 256, 384 or 512 bits)
SLEEP|duration|Pauses for a number of seconds
UNCOMPRESS|string|Decompresses a string
USER||User name and host of the client
UUID||A universally unique identifier
UUID_SHORT||A short, server-unique 64-bit id
UUID_TO_BIN|string_uuid [, swap_flag]|16-byte form of a UUID string
VALUES|col_name|Value INSERT would have inserted, inside ON DUPLICATE KEY UPDATE (deprecated)
VERSION||Server version
`

export interface FunctionDoc {
  name: string
  /** the argument list as shown, e.g. "date, format" */
  args: string
  description: string
  /** the required arguments, which become snippet placeholders */
  required: string[]
}

export const FUNCTION_DOCS: FunctionDoc[] = FUNCTIONS.split('\n')
  .filter((l) => l.trim())
  .map((l) => {
    const [name, args, description] = l.split('|')
    const required = args
      .split(' [')[0]
      .split(', ')
      .filter((a) => a && a !== '...')
    return { name, args, description, required }
  })

/** Words that MySQL accepts but the editor's built-in list leaves out; merged into the keywords. */
export const EXTRA_KEYWORDS = `duplicate key ignore low_priority high_priority delayed quick straight_join
  sql_calc_found_rows recursive rows range unbounded preceding following current row
  over partition window lateral cross natural using force use index outfile infile
  returning generated nowait skip locked share mode
  rollup cube separator escaped enclosed terminated lines fields optionally starting
  explain analyze format describe columns exists
  if then elseif leave iterate loop repeat until while do declare handler continue exit condition cursor
  sqlstate signal resignal`
  .split(/\s+/)
  .filter(Boolean)

/** The snippet inserted for a function: required arguments become tab stops. */
export function functionSnippet(f: FunctionDoc): string {
  if (!f.required.length) return `${f.name}($0)`
  // $, } and \ would end or start a snippet placeholder early
  const esc = (s: string): string => s.replace(/[\\$}]/g, '\\$&')
  return `${f.name}(${f.required.map((a, i) => `\${${i + 1}:${esc(a)}}`).join(', ')})`
}
