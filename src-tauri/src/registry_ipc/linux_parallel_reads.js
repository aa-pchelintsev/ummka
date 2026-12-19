// Exercise WryHandle::clone through real IPC while Tokio completes earlier reads.
(async () => {
  const waitFor = async (selector) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const match = document.querySelector(selector);
      if (match) return match;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Missing ${selector}`);
  };
  const address = await waitFor("#server-address");
  for (let batch = 0; batch < 500; batch++) {
    const results = await Promise.all(
      Array.from({ length: 32 }, () =>
        window.__TAURI_INTERNALS__.invoke("list_installations"),
      ),
    );
    if (!results.every((list) => Array.isArray(list) && list.length === 0)) {
      throw new Error(`Unexpected installation list in batch ${batch}`);
    }
  }
  // An empty submission must trigger local validation without contacting a server.
  address.form.requestSubmit();
  await waitFor('#server-address[aria-invalid="true"]');
  return "ok";
})()
  .catch((error) => String(error))
  .then((result) => {
    location.href = `/ipc-result?result=${encodeURIComponent(result)}`;
  });
