sap.ui.define(["./Data"], (Data) => {
	"use strict";

	/** No rows yet, but what the definitions say about their sets @param {Iterable<Definition>} definitions */
	function emptyData(dialect, definitions) {
		const data = new Data(dialect);
		for (const { set, filter, drafts } of definitions) {
			data.fetched.add(set);
			if (drafts) data.listsDrafts.add(set);
			if (filter?.trim() === "IsActiveEntity eq false") data.allDrafts.add(set);
			if (!filter) data.complete.add(set);
		}
		return data;
	}

	return emptyData;
});
