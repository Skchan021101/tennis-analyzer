// Starter drills for the player report, one per checkpoint and direction
// ("lo" = below the target, "hi" = above it). They are a coach's starting
// point: every drill can be edited in the report before it is printed.
// A shot-specific drill (byShot) replaces the general one for that shot.

export const DRILLS = {
  'loadKnee:hi': {
    name: 'Sit and lift',
    how: 'Feed low balls to the hip. The player touches the outside knee with the free hand during the take-back, then drives up through the shot.',
    dose: '3 × 10 balls',
    byShot: {
      serve: { name: 'Bend and launch', how: 'From the trophy position, bend the knees, hold for one count, then drive up and out to the ball. Then repeat without the pause, so the bend flows straight into the drive.', dose: '3 × 8 serves' },
    },
  },
  'loadKnee:lo': {
    name: 'Balanced base',
    how: 'Shadow swings from a comfortable athletic height, recovering to the ready position after each one. Look for balance, not maximum depth.',
    dose: '2 × 12 shadow swings',
  },
  'contactElbow:lo': {
    name: 'Freeze at contact',
    how: 'Feed waist-high balls a step away from the body. Hold the contact position for two seconds after each hit and check the hitting arm is long.',
    dose: '3 × 8 balls',
    byShot: {
      serve: { name: 'Reach and catch', how: 'Toss and catch the ball at full stretch with the hitting arm straight up. Then serve, reaching to the same point.', dose: '10 catches, then 3 × 8 serves' },
      overhead: { name: 'Point, move, reach', how: 'Feed lobs. Turn, point at the ball, move under it and hit at full reach with a straight arm.', dose: '3 × 6 lobs' },
      backhand1: { name: 'Straight-arm backhand', how: 'Feeds to the backhand a full arm\'s length away. Freeze at contact with a straight hitting arm and the racquet face square.', dose: '3 × 8 balls' },
    },
  },
  'contactHeight:lo': {
    name: 'Legs set the height',
    how: 'Mix low and high feeds. The player adjusts height by bending or extending the legs and keeps the racquet head above the wrist on low balls.',
    dose: '3 × 10 balls',
    byShot: {
      serve: { name: 'Toss to the target', how: 'Place the racquet on the ground in front and to the right (right-hander). Toss so the ball lands on the strings, a little higher than now. Then serve to the same toss.', dose: '10 tosses, then 3 × 8 serves' },
      overhead: { name: 'Get back early', how: 'Feed lobs of varying depth. Turn sideways and move back before the ball peaks, so contact is at full reach.', dose: '3 × 6 lobs' },
    },
  },
  'contactFront:lo': {
    name: 'Catch it in front',
    how: 'Feed the ball; the player catches it out in front with the non-hitting hand, then hits the next feed at that same spot.',
    dose: '2 × 8 catches, then 3 × 8 balls',
  },
  'contactFront:hi': {
    name: 'Let it come',
    how: 'Rally down the middle. The player lets the ball come to the side of the body instead of reaching forward for it, keeping the chest over the feet.',
    dose: '3 × 2 minutes',
  },
  'finishHeight:lo': {
    name: 'Finish and catch',
    how: 'After each hit, finish over the opposite shoulder and catch the racquet throat with the free hand. Hold the finish for a count.',
    dose: '3 × 10 balls',
  },
  'finishHeight:hi': {
    name: 'Through the line',
    how: 'Place a cone a racquet length past contact. Extend the strings toward it after contact before the finish.',
    dose: '3 × 10 balls',
    byShot: {
      slice: { name: 'Long and low slice', how: 'Slice under a rope or towel hung above the net. Extend forward along the line of the ball and keep the finish at shoulder height or below.', dose: '3 × 10 balls' },
      fhVolley: { name: 'Punch and stop', how: 'Volley feeds; stop the racquet just after contact with the face still showing the target.', dose: '3 × 10 volleys' },
      bhVolley: { name: 'Punch and stop', how: 'Volley feeds; stop the racquet just after contact with the face still showing the target.', dose: '3 × 10 volleys' },
    },
  },
  'takeback:lo': {
    name: 'Unit turn first',
    how: 'On the split step, turn the shoulders with both hands on the racquet before the ball crosses the net. Only then take the racquet back.',
    dose: '3 × 10 balls',
  },
  'takeback:hi': {
    name: 'Compact take-back',
    how: 'Stand with the back about a metre from the fence or a wall, so a long take-back hits it. Rally with a shorter backswing that starts on time.',
    dose: '3 × 2 minutes',
    byShot: {
      fhVolley: { name: 'Racquet in front', how: 'Volley with the back against the fence. Block and punch with the racquet kept in front of the body.', dose: '3 × 10 volleys' },
      bhVolley: { name: 'Racquet in front', how: 'Volley with the back against the fence. Block and punch with the racquet kept in front of the body.', dose: '3 × 10 volleys' },
    },
  },
  'shoulderTurn:lo': {
    name: 'Show your back',
    how: 'During preparation, turn until the opponent could see the player\'s back (or the logo on the shirt). Hit from that turn.',
    dose: '3 × 10 balls',
  },
  'trunkTilt:lo': {
    name: 'Step in and through',
    how: 'Feed slightly short balls. The player steps in and finishes with the weight on the front foot, the back heel up.',
    dose: '3 × 10 balls',
  },
  'stance:lo': {
    name: 'Wide base',
    how: 'Put two markers a little wider than shoulder width. The player sets the feet on them before each hit.',
    dose: '3 × 10 balls',
  },
  'stance:hi': {
    name: 'Recover in balance',
    how: 'After each hit, recover to the centre mark in two steps. If the base is too wide to recover, narrow it.',
    dose: '3 × 10 balls',
  },
  'swingTime:hi': {
    name: 'Accelerate to contact',
    how: 'Shadow swings from the end of the take-back, as fast as possible to contact and through. Then hit, keeping the same acceleration.',
    dose: '2 × 10 shadow swings, then 3 × 8 balls',
  },
  'wristSpeed:lo': {
    name: 'Legs and trunk first',
    how: 'Medicine ball side throws against a wall from the hitting stance: legs, then hips, then shoulders, then arms. Then hit the same way.',
    dose: '3 × 8 throws each side',
  },
  'tossArm:lo': {
    name: 'Hold the tossing arm',
    how: 'Toss and hold the tossing arm up until the racquet starts up to the ball. Check the shoulder line stays tilted.',
    dose: '3 × 8 serves',
    byShot: {
      overhead: { name: 'Point at the ball', how: 'Feed lobs. Point at the ball with the free hand until the swing starts.', dose: '3 × 6 lobs' },
    },
  },
};

export function drillFor(key, direction, shot) {
  const d = DRILLS[`${key}:${direction}`];
  if (!d) return null;
  const s = d.byShot?.[shot];
  return s ? { ...s } : { name: d.name, how: d.how, dose: d.dose };
}
