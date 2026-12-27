const nameInput = document.querySelector('#name');
const description = document.querySelector('#description');
const steps = document.querySelector('#steps');
const count = document.querySelector('#count');
const review = document.querySelector('#review');

function update() {
  const text = steps.value.trim();
  const lines = text ? text.split('\n').length : 0;
  const tooLong = text.length > 1200 || lines > 16;
  count.textContent = `${text.length} / 1,200 characters · ${lines} / 16 lines`;
  count.classList.toggle('invalid', tooLong);
  review.disabled = !nameInput.validity.valid || !description.value.trim() || !text || tooLong;
}

window.skillEditor.onSelection((text) => {
  steps.value = text;
  update();
});
document.querySelector('form').addEventListener('input', update);
document.querySelector('form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!review.disabled) window.skillEditor.review(nameInput.value, description.value, steps.value);
});
document.querySelector('#cancel').addEventListener('click', () => window.skillEditor.cancel());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing) window.skillEditor.cancel();
});
