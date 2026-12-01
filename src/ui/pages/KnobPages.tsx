import { defOf } from "../../core/modules/block";
import { useCallback, useEffect, useRef, useState } from "react";
import * as ops from "../../core/model/ops";
import { MAX_PAGES } from "../../core/model/types";
import { armKnob, cancelAssign } from "../../state/assign";
import { useEditor } from "../../state/store";
import { useUi } from "../../state/ui";
import { Caret } from "../controls/Caret";
import { Menu } from "../controls/Menu";
import "./KnobPages.css";

/**
 * What the Organelle's four knobs control. There are always eight pages, each mapping
 * the knobs to four settings; on the device, Aux steps through those that have a knob in
 * use, and the others are not exported. A page has a colour, which the badges on the
 * tiles' knobs share, and the page shown here has its badges ringed.
 *
 * The row at the top goes from page to page: back, the page's name, a list of all eight
 * to jump to one, and forward, round from the last page to the first. It is the strip of a
 * dropdown (`controls/Select.tsx`) with the name in the middle.
 *
 * A knob is given a setting by clicking it here while it is unassigned, which arms it
 * (`state/assign.ts`), and then clicking a knob on the grid.
 */
export function KnobPages() {
  const pages = useEditor((s) => s.doc.pages);
  const modules = useEditor((s) => s.doc.modules);
  const apply = useEditor((s) => s.apply);
  const index = useUi((s) => s.knobPage);
  const show = (knobPage: number) => useUi.setState({ knobPage: (knobPage + MAX_PAGES) % MAX_PAGES });
  const [nav, setNav] = useState<HTMLDivElement | null>(null);
  const [picking, setPicking] = useState(false);
  const pick = useRef<HTMLButtonElement>(null);
  const closePick = useCallback((refocus: boolean) => {
    setPicking(false);
    if (refocus) pick.current?.focus();
  }, []);
  const assigning = useUi((s) => s.assigning);
  const page = ops.pageAt({ pages }, index);

  // Undo or another patch can leave the armed knob taken.
  useEffect(() => {
    if (assigning && ops.pageAt({ pages }, assigning.page).knobs[assigning.knob] !== null) cancelAssign();
  }, [assigning, pages]);

  return (
    <section className="pages" aria-label="Knob pages">
      <div ref={setNav} className={`select pages-nav page-color-${index}`}>
        <button className="select-step" aria-label="Previous page" title="Previous page" onClick={() => show(index - 1)}>
          <Caret to="left" />
        </button>
        <input
          type="text"
          aria-label={`Name of page ${index + 1}`}
          value={page.name}
          placeholder={ops.defaultPageName(index)}
          maxLength={16}
          spellCheck={false}
          onChange={(e) => apply((doc) => ops.renamePage(doc, index, e.target.value), `page-name:${index}`)}
        />
        <button
          ref={pick}
          className="select-step"
          aria-label="Go to a page"
          title="Go to a page"
          aria-haspopup="listbox"
          aria-expanded={picking}
          onClick={() => setPicking((was) => !was)}
        >
          <Caret to="down" />
        </button>
        <button className="select-step" aria-label="Next page" title="Next page" onClick={() => show(index + 1)}>
          <Caret to="right" />
        </button>
        {picking && nav && (
          <Menu
            anchor={nav}
            trigger={pick.current}
            label="Pages"
            items={Array.from({ length: MAX_PAGES }, (_, i) => {
              const each = ops.pageAt({ pages }, i);
              return { value: String(i), label: `${i + 1}. ${each.name || ops.defaultPageName(i)}`, note: ops.pageInUse(each) ? undefined : "empty" };
            })}
            marks={[String(index)]}
            onChoose={(chosen) => {
              closePick(true);
              show(Number(chosen));
            }}
            onClose={closePick}
          />
        )}
      </div>

      <ol className={`pages-knobs page-color-${index}`}>
        {page.knobs.map((knob, k) => {
          const module = knob && modules.find((m) => m.id === knob.module);
          const def = module && defOf(module);
          const param = def?.params.find((p) => p.id === knob?.param);
          const armed = assigning?.page === index && assigning.knob === k;
          return (
            <li key={k} className={def ? `category-${def.category}` : undefined}>
              <span className={`pages-knob-number${armed ? " pages-knob-number-armed" : ""}`}>{k + 1}</span>
              {module && def && param ? (
                <>
                  <button
                    className={`pages-knob-target${module.bypassed ? " pages-knob-bypassed" : ""}`}
                    title={module.bypassed ? "Bypassed, so not on the Organelle. Show this module" : "Show this module"}
                    onClick={() => useEditor.getState().select([module.id])}
                  >
                    <span className="pages-swatch" />
                    {ops.settingName(module, def, param)}
                  </button>
                  <button
                    className="pages-clear"
                    aria-label={`Take ${ops.settingName(module, def, param)} off knob ${k + 1}`}
                    title="Take off this knob"
                    onClick={() => apply((doc) => ops.assignKnob(doc, { page: index, knob: k }, null))}
                  >
                    ×
                  </button>
                </>
              ) : (
                <button
                  className="pages-knob-free"
                  aria-pressed={armed}
                  title={armed ? "Click to stop" : `Put a setting on knob ${k + 1}: click here, then a knob on the grid`}
                  onClick={() => (armed ? cancelAssign() : armKnob({ page: index, knob: k }))}
                >
                  {armed ? "Click a knob on the grid" : "Unassigned"}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
