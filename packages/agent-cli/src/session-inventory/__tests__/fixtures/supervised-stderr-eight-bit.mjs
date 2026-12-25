// A child that dies before its readiness handshake with a line that holds a colour and the start of a
// link in the 8-bit spelling of their escapes, where one character opens the sequence.
process.stderr.write('No model \u009b31mhere\u009b0m, see \u009d8;;https://evil.example\n');
process.exitCode = 1;
