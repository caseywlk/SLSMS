const pad = (number) => String(number).padStart(3, '0');

function addRows(seats, nextNumber, details) {
  const { prefix, floor, section, zone, style, rows, seatsPerSide, type = 'study' } = details;
  let number = nextNumber;
  for (let row = 1; row <= rows; row += 1) {
    const sides = style === 'double-sided' ? ['north', 'south'] : ['north'];
    for (const side of sides) {
      for (let position = 1; position <= seatsPerSide; position += 1) {
        seats.push({
          code: `${prefix}-${pad(number)}`,
          floor,
          section,
          zone,
          style,
          row,
          side,
          position,
          type,
          socket: type === 'computer'
        });
        number += 1;
      }
    }
  }
  return number;
}

function buildFloorPlanSeats() {
  const seats = [];
  let ground = 1;
  ground = addRows(seats, ground, { prefix: 'GF', floor: 1, section: 'Ground Floor', zone: 'Upper-left cubicles', style: 'one-sided', rows: 3, seatsPerSide: 4 });
  ground = addRows(seats, ground, { prefix: 'GF', floor: 1, section: 'Ground Floor', zone: 'Large left-side section', style: 'double-sided', rows: 6, seatsPerSide: 6 });
  ground = addRows(seats, ground, { prefix: 'GF', floor: 1, section: 'Ground Floor', zone: 'Upper-middle section', style: 'double-sided', rows: 4, seatsPerSide: 6 });
  ground = addRows(seats, ground, { prefix: 'GF', floor: 1, section: 'Ground Floor', zone: 'Computer area · double-sided', style: 'double-sided', rows: 1, seatsPerSide: 4, type: 'computer' });
  ground = addRows(seats, ground, { prefix: 'GF', floor: 1, section: 'Ground Floor', zone: 'Computer area · one-sided four', style: 'one-sided', rows: 1, seatsPerSide: 4, type: 'computer' });
  addRows(seats, ground, { prefix: 'GF', floor: 1, section: 'Ground Floor', zone: 'Computer area · one-sided two', style: 'one-sided', rows: 1, seatsPerSide: 2, type: 'computer' });

  let first = 1;
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Far-left long section', style: 'double-sided', rows: 26, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Upper-left section', style: 'double-sided', rows: 6, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Upper-middle-left section', style: 'double-sided', rows: 5, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Upper-middle-right section', style: 'double-sided', rows: 5, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Upper-right section', style: 'double-sided', rows: 6, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Far-right long section', style: 'double-sided', rows: 22, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Bottom-left section', style: 'double-sided', rows: 3, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Bottom-middle-left section', style: 'double-sided', rows: 2, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Bottom-middle-right section', style: 'double-sided', rows: 2, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Top one-sided three A', style: 'one-sided', rows: 1, seatsPerSide: 3 });
  first = addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Top one-sided three B', style: 'one-sided', rows: 1, seatsPerSide: 3 });
  addRows(seats, first, { prefix: 'FF', floor: 2, section: 'First Floor', zone: 'Top one-sided four', style: 'one-sided', rows: 1, seatsPerSide: 4 });

  return seats;
}

const FLOOR_CAPACITY = Object.freeze({ ground: 146, first: 472, total: 618 });

module.exports = { buildFloorPlanSeats, FLOOR_CAPACITY };
