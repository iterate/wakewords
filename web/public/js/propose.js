const $=id=>document.getElementById(id);

$("proposal").onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,word=$("word"),note=$("note"),button=form.querySelector("button"),status=$("sent");
  if (button.disabled) return;
  button.disabled=word.disabled=note.disabled=true;
  form.setAttribute("aria-busy","true");
  status.removeAttribute("data-error");
  status.textContent="Sending…";
  try {
    const response=await fetch("/api/proposals",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({word:word.value,note:note.value}),credentials:"omit",redirect:"error",signal:AbortSignal.timeout?.(10000),
    });
    const result=await response.json();
    if (!response.ok || !result.ok) throw Error(result.error || "Please try again.");
    form.reset();
    status.textContent="Thanks — it’s in the private review inbox.";
  } catch (error) {
    status.setAttribute("data-error","");
    status.textContent=error.message || "Couldn’t send this time. Please try again.";
  } finally {
    form.removeAttribute("aria-busy");
    button.disabled=word.disabled=note.disabled=false;
  }
};
