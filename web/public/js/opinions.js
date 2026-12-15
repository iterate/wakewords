// These lines test the player's preference. Their acoustics can be
// identical through the deadline for a wake, so neither is a fit label.
export const opinion=text=>/^let[’']s get [a-z]+ on the (case|slide)\.$/i.test(text);
