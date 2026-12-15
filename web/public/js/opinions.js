// Older recordings can contain these retired prompts. Both endings
// can sound identical through the deadline. Never train on either.
export const opinion=text=>/^let[’']s get [a-z]+ on the (case|slide)\.$/i.test(text);
