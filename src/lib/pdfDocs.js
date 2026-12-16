// ZaMarket's documents as PDFs: the receipt, the written agreement (Order
// ahead / We buy it for you) and the payout statement. The same code runs in
// the email sender (Netlify) and behind the download buttons on the site, so
// a downloaded copy is always the one that was emailed.
//
// Plain A4, white paper, ZaMarket's violet, and a QR code that opens the real
// record on zamarket.shop so anyone can check a document is genuine.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'

const LOGO = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAALwklEQVR42u3bd3RUVRoA8FveffNm0kNIIBlQQg/JUg/SJKt7YEVBERWleNalKCpVIqIILlINghQVWXCRuKurLC4rFpqUsIIQaYFAqElIAEkvM5lXbtk/ngxDRFkwQeO5NzmTf3LuZH5z7/d997sTGBreAMjx4wNJAgkkgSSQBJJAEkgCSSA5JJAEkkASSAJJIAkkgeSQQBJIAkkgCSSBJJAEkkMCSSAJJIEk0K94KLfyyTjnQoifNwfE+Ps3VQAuwDVmgwDC2nvjbxGQEMKiNCw01OFQwU0TQYAQqqiopIwCIDQUigCu+SsQcUF1XlWfgIQQQoinnxo1csQTjWKi+c0tIgEcDse+jIzH/zTSV+XpHv5438gXCNQCF5G9cP5T/PKBqrUYknoDZBjGqJFPLEidjzHijN0cMsKk8NKl2XNTi8sKE8P73h81S0PhQlw1m4K0rytWHfasR1CpNytI143k3nfOmvkKgsAyzZubBCPkq66eNHnKrt3pt4X87qGoVA2FMXHVbAQ6TlXv+KJkNhe0FoHqNotZltWs2W2LF6VGNoiklN5k5IEQIDR3furaT9ZFuhoPil4QrbZiwrpKEJJiK++Tohe8rLQWdep2BTHGXC7X66nzEtolUUtHCGGMAYTXiL12jmOUXWsDKsSxJi1t8dJlDqINiJrZ0tnbEnqN2G0J/dOS6RfMLAK1+pHmhRCc86kvpPTvP8BO8B6P91x+fmVFJYRQCGFaJhAAQEApo5RSStu0ad2qZYsaRkTVduzY/uK0GSY1/tgwpWvoUCaMGkkdQWVL6YIjns8U6Kg3dRCl9N5+9wwaeP/atWuPHDlyPPvk8ezsoqJi/+vnnPsxDcOMi4v95wdpECIAWICOeurkiQkTUwpLLnaNfLRP5GQuWI3aR4GOA55128vexFCBANYbIIdDLS0tvW/AoPyCAsMwMUYYY4TQVZHFpmTM5XQuXDC/U6dOlnlldSiKUlZWNuG5549mH20V3mNg1BwCnTVCD4FavnFoQ/EMKozayuu3CIhzsXdfBoQQIeRyOX+itsYIvTpz+oAB/al1JSshhChl017+y5avtrpDEh6LXtaANGWC2wEYQggB5IJ9Z2avK0opp+frYnPVeZBWFOX65bVlTRw/9qknRzPL9J9CIIRYIYsXLV6T9neHqgbjBvur1u6t/IcCCQAQAoghgQBVsaJj1ZvLrYK60wEAwF/wXxF8Pv3hhwauXPG206kFxmaiOtevXz9y9BjDMDDGXFAKTH897f8BIcJQ/eFp4zcCpBtG9zu6fvRhWkx0jEWtAB3Hgf0HBg8ZfuHCRUK+DysWpdSy7CWGFUUlBEIIfnunef8wTat5fLO3lr0R06hxYGAmhJw/XzB2/KSCgvMOh8PehpTSdgkJPXt2c2pOAETWseO7/rvbNM3rbuH6CkQpjQgPX7ZkUbvEJMu8UvJhjL3V1ZNTpn67/6DTqfmLqfHjnkl5bmJUw4Z2SWkavi1bt02aPKWg4Lx/idXdwA7NdYtbQhjjhQvmPfjgg4E6EEII0cyZc1aved/hcNg7yDCM4cOGLHz9teAgF7UszihnFGPcuk1C+6R2m7Zs9Xi8gaVDvQey98uUlEnjxz3LAuIOhFAh6ur30l6dPQ8hZL9mwzB69uj+zvKlwUFBgec4IQRnNL55i6ZN4r7cuNmiFNVlPLqlQLphDBvy6Nw5sxACga1Fomrbt29/dtwkXdcxxvYpt4nbvfrdvzaLb0Yt6xrWnCUmJhKCt23bASGsu5h964B0Xb/7ruQVy5cFBwddndTVE9nZI0Y97U9bjDFN095a9kbv5OTAEP7DBdm1a9fSktK9+zIwxnVkdIuATNNs27bN6lUr3E3cgStCUZSy0tJRTz6z/8ABf9pijM14+cURI56oUVsrRMUI+Q9xQgiMUa9ePbKzT2RlHaujgH0rgCilDaOi3l21vEPHjoErwj5PTE6Zuv7TDZqm+duPw4cNmTlzBgTCvw0xxh6PZ9GiJeUVFW0T2vrbkkIIp9PZs0f3PXv25ucX1EXir3MgzjkhZOmShf369auRthRCFi5avPTNt1VVtTeIrus9undbsXxZSEiwfxsihDgXz0+dlrpg0fYd6e3bJ7Vs2Zoz6p8/PCKyS+eOW7ZuKysrs0NYvQGyC5kZ018aPXpE4H6xQ8/atZ9MmTrNhmCM6breonnzd1e9Ex8f79+GdoJ76+3lCxcu0TTN5/Pt2bP3ruRejRrH+tcRZyw2zt2qZfMvNm7SdaN2E38dAgkhDMMcNfLPr0x/yb7ZuPKsipJ5OHP8xBSfroeGhISFht5+W9O+ff8wf96cDh06UMuEl4dCtI1ffjlp8hRKqd2TLC4uycw82u+ePqEhoVfiEWctW7WKjAjfvGWrEKIWA3adnMXsex5d1/vfd++a91YGB12VtuweSHl5+cWL3zmdWkhIiMvlUlWVqHZXhInLLxsiJSvr6COPDsvNzQuMwT6f/vCgB1auXO7UrpxyIYQI41mz572WulBRlNoyqk0gIQRljFoWISQ4OLhLl07L31zStGkTSimEEGMMIAYACm7pum6aZrXPV1RUeKmwqKioqLyivLKystJT5any6IZ++TIDZ3y7/3DmEVVVL/euEYQQCGCY5nMTxs2Z9ap9X+uPVhZlY8dOWPP+B5rmqJX6qBaA7MRsUerUtObN45Pv7NW5c8cunTvFxzdTHS4AALV0r9ebm5d34sTJs7k5Oblnz+bm5J07V1Xh5RRyC3CKFK4R4VJhkIpcCOKAjr1CFGL3N0zh03mVwatM7rW4qTPP66lznx4zhgb0khRFKS0tHfPMhPT0XdU+n2EYhJCfUyX9LCDOuWlaqkqaNHHffVdy/3v7devWNTwiCgAguFVYWJR1LOvQ4cz9h/YfPpJ56WIJ05FGIyJI0wi1cbgaG6Y0ClMahSoxoaSxhkIxxAgqP97fERxwLigXjALD5NVbi5ccph+l/W11//sGWKYv8NBrmmZubt7hzCO7d3+zfWd6bm6erus3J3WTQIwxy7LCwsKSk+8c+tjg5N69IhtEAwAs05d17PjO9PSdu3Z9eyDDW2FiIySGtHa7kuKcSW4tsQG5XUUuBSoAAA4EExYXlAmLA8YBY4LWuA60/0gFqgggCDECGEKEAFagavDqtPOjS8MOfvh+2h13dA984wKu/ERJceHuPXu3bNm2I31nTk6eaZqqqv7/me6GgTjnpmm64+IGPzJo+LCh7dq1ZYyVlJScOZtz6HDmhs8/25uxT69iDUmLdqF9EoL6xGqJCiQQIi8rLbXyq9glDyvysGIPK/KyclN4Le4zRbXJq01RbQkfF9e4GkNQIVBToYsgJ4FOFbkI0Jw4tJqVHancFBvbaOAD90eEhxFCIiIiIiPt78iGUQ2CgoKdTs0O/15Pxdavtn/88bod6buKi4sxVhTl+gvqBoDsFnJ0TPSQwQ8PGzY0KMj5zd59X3/9zdGsrLy8c5WeCq+3uqHSolP4A62Cfh9B3JXs0kXjWKF5qsTKLaG5HlZEhcmExYTJAA34kAqEAH7/aH9d44MLl7+AAEDYNz8CCAiQAlXGmGGYQnCEkKIohBBFUQhRHA5HTHS02+2Oi2vcxO1u3bpV+/ZJkRGR587lb9y0+V/r/n006xjn4qeZbgAoODioR/duHTu2tyyakbH/4MFDZRUV1LKwggl2RKstOoQMjHG0/M7IzjcOXjCyvLzU5F4BOATI3hoBHHVYmgY+ci44Z3a55HQ6XS5XXGzjpKTExMR27tjYnLy8DRs+P3X6jGEYtQCUkNAWAHDm9JnyigqMsV1rQAgF4GG40e3ObsXW2ULzpI9X2redEKA6tbi56oxzTikVQoSEhDRt6o5v1uxsTu7p02d+LCrdABBjTAhxzUQgAGeCQoAQxL8qlOsegxjj9qVmLfSkf2IWOxaAejXs2vW6h1v5IU4ggSSQBJJAEkgCSSAJJIcEkkASSAJJIAkkgSSQHBJIAkkgCSSBJJAEkkBySCAJJIEk0C85/gdjs8zRQj53EgAAAABJRU5ErkJggg=='
// The founder's signature (ink only, transparent), signed for ZaMarket.
const SIGNATURE = 'iVBORw0KGgoAAAANSUhEUgAAAaQAAAFVCAYAAACggpuJAAA8dklEQVR42u19LbPkSJblndkmS9bMzRa1DfIhY7ZQDQeqYEM9uMviwR0WQYe9+Akv6LIUbZaiy8rpsHba0OnABSFtqdT+/SWXdI5ZWnZXZr6IUEh+7se55/7DP/3LgwAAAABgb/wjLgEAAAAAQgIAAAAAEBIAAAAAQgIAAAAAEBIAAAAAQgIAAAAAEBIAAAAAQgIAAAAAEBIAAAAAQgIAAAAAEBIAAAAAQgIAAACAQPwBlwAAAAAwgK1+Z0SkiEiCkAAAAIBa4ER0I6JhRUq0IqQHEQkQEgAAAFAyI7rNv7jhzzkR/SSiX3KTEggJAAAAWGdE3JO4fhLRJxGNICQAAAAgBxEN868uIpv6nn/GSBl6SyAkAAAAQmku4ecMRDQRZN8AAABABPoMZEQQNQAAAAApGU0X0CsKkYaDkAAAAIDgzMinX7RIvBclXWf4d2r+BUICAAAAvDOZfv5lw0JC4/z7QjjDitCQIQEAAADR6CxkJFdENK3+/xoLQS1CBlop9ThBZQcAAAAEqOp0faOJiF6bbMiWPU0bQsqWJYGQAAAAzo+bhkRoJqJXoOOC8vxvICQAAACAtmW6L0O284qw/2EE2TcAAAAQOfy6haBCBqkgJAAAAMA0c6TLjD4SRAjMoMojODUAAAAAZJg50okYPhMVcaxUDwmEBAAAQKd1796Sx5PSfOdYyR4SCAkAAOB8ZPRFf1+uU/QWMeT4+dmzIyL0kAAAAOgASrmFCJjF4mchhmWdBGnmjWSGvhRUdgAAABfKcBabn7W7AnPMBinH35PUmJkqCAkAAKBNEurp94vyQg5+n8zltnJakBnfO0p2AAAAJyAhvjIt5RVk4N8zgUz09qYbE/tHICQAAAA6vuv2104L8tiqzyRX9kHK899yTW8KhAQAAEDHmgtaSnLcsySnVoe+0pToWMDPsinybvR2bhgjMiQCIQEAANChlHLfnge6WvV6FiISlkzr5rHjyIeYfqz2II2efSaVsx8FQgIAACifGbnKc2sSEqt9RMrxb4Tl564FDGy18ZU5iLObSe5Jfz+3xEptiwUhAQAAlMXdsodoOdDHFRGFHvCmv7/83Ncqg1lIyadsyFcZ3bq/1CFDAgAAOCYZfVn+fFxtYZWZ/eq2ZEQrdZ1YKfz4Rmqu+wzDnC2ZXBqQIQEA5Z3/cK12fuFSAYFEcbNkNa/5kFcZ1ksww8+XjlKfWJHX3fJ++fznE0QNAEDFZLfd6ncXhgzGlMB1dhDdDeWwUJm1i/RM6yVC1kFIejuAT/P77ixmrUVdG0BIwBWJ6O5JQtuHv5+jyc+cZQrgVBhIX6YTq6xFZrp/egMhxO4mWpR13xHPB8HtGwDCyOiL3tLWLvHA+dVgXnn261fUWJPOUf4dDCWyRbGWy7aHG+5jFeG+sCWzj0wZHAgJAEgvZf1hqZHHzmzcLnBA93PE/CsR/XX+9XM1TAn8Rth3Qy/yVaDUaxMzpL6WpPeQ7EftFeco2QF0kRmQLsE00kQ63/OfPU9K4ndDxL8WgfTz5xcXv89uGoJespVn5myDGcp1gt7lZMpkmDoR0S9z8NU7MmcFQgIAcpbXvgOzGLV6GKfV4TwYItL7fBBMJ4v0fbO/xRj048KCj95ARo9C6kxuIIgSgZGaSc5W6obsGwA8Ivwvj0NVrYb7xlXTWW7MI6f50BkMBzid4EBe3KCHyH/3nK+humCpTmc4Oha8t5lByl0CckVKXPP5u1yvDUIC6MQrnLnDe0usvMK2JKQrXyzkNWwOhEV+e/Qs4Z4g1lhP9j8uFvj0lvulFAmSplwnC35OYbApWmTunyAkACCrRJs0UeuLfrNoCS03LDV6qZH2stXw4FHJ6J7p54wX6ikNGeaAYleaF1kBEbB2Yn0NHjkIGCo7gE46mEga9dFjVZZLsTwxKZm6veY3KL0h/0X+5RvXdfu+cHZEBTay6pb65Zo9yrG6nOVSXIKQgDNGrJ1hOl5krKnr5jTYAeeTuGdm9KR3SfLTIxrvLiIJ15mmvgrP8OiCHlGBkFwzaLcctkIgJOAKU/KPAiWN0aBqyrGbhiqXN7mHymqdXXLP0h27WFl4ycJl5XKdqCAkYZGDuiAkgK5cqmOaiLWU2umpsRHyLV8sA6fLoOl9p3XWNvJc5lBeERJfftDyZaxoRlVyN+CGwVvaOUOiHIEYCAmgE9XzdaWM0kOrOsLrLOSyWBj9XJU5+tV/GyqXnAbL59JN6mddN0DHFYB0BRwSYnpWtQQkPMFbD4QE0BVl3kxTqpMVXl8EZAdflp4Nz2xxFCP+WJeeTMSjMmRfR19XQpqeYo2gi+2QHZHnfcBTv3MQEkAnFTLUaPTalGe94X36kM1XhcPctrrAVnpiAaVFTuckJL7TvWb6vvYio1Hz+iAkAA7LpO/v1CotTZoDqdMMz34HZC8/CosCBsshIxyHIs/Ydzjavfa9Uw+HGwZwa3523X0/eWRxICTgUoTUVbRtIUvPxfS+mKeNkcmSqObgsIvIQw6c7mSENBiyo6lSdsQjZsJKZ2ej55wUCAmgq7gy6Ewta2MbLa5nkoZIxVku9wQd0THDzh4VcTDZXussSjvTbNVzx56NqERI3NE/lZElXRASQGdT1t08yme1DouXQRWVUlf/ykxKnWVnj4i0j7FF6t2JljvyiiMFOlJgO/WPdN+7ot8bE2fpHYKQgKNnR6yyp5crS5Ka/lbnKPW5BndzzijZPP5ihiOXso3J5bs/QdnOpJp87TwvNlbeFmwKQpRHfxKEBNAV+kc6l2XaUXkkNGU7bnFA+KR32ce2O4dl8odjhhLnyzPa5oZrPlqUeUk9hYYDH7FzhjLtqLAjx9hDdNkOhATQgcso/Y5N3pCHkwy9h5dmiHe0HIpDgeHhKYDETZGySLSdaf0+GwzZUU1BAdtRYcccZdpsxAhCAqixntDg4a9GpDdzbGE5nM97EAbikY5spS8g9RaBdkChS+HYwTOkG+ln3F6VKwF7lqZd/Supsc9iICTgyET0g4h+nX//Of/vb8Nhxg0ro1vYRSQ9IkYbCUykt+whzWLAHOW6KdNgpjphhsQqrgqnhNJw6WvQOSoB2eykQEgANeAL9tOwGvxmWJtsmslopaY+Og4T1zZRYZBgp+yd6Q0Zpcg05Mou4sogdwh8uh0JiSzKShASQGfbJ+MaGO3mTIk5Slevhkw/bWU7322ipvUWsVnSYJg7ooKNfzqBmGHvsjAz7Pfas3+kHP8NJTvgkA/7d+Df5Ya5HrGDMwM5siDpKQ0nhyRces4RhcqWVeDBZouCuYOQWEU7ndLlOtlAljbtULq0iYd09xIICTgUGf2IiPC/DWIG2dhKBGWJIsfAnzNlEDdwQ6Rfwj2g1gH5g37bJfXXAmvTe0NmMu7wWffMPJlnD1SBkACqWMO+G/bAxE69s8hDYvCQWrdCSpRpCaAM3PLqY680Zsiy5Co6lpUDmkEjcukKS633UHGyBp597pElZrkuf8BZC3hmJmx14/1z5A24DHh2HqUuHvAwyoNcSxWp2hvp9/ZBS8YjI+doYgiEG2Zh5A6qt7vFZukjw+FoKgWKBoa/W5hBKhaAIUMCQrIZlaj0uluGOwW93Qoe9HYveHiafYYMdrYQ2aoMw7YhZTuTy4DKUDpSq3uCVcgWB3qX6rqCw8MpM1e1LItaJESWI7NDhgS4trDyTOUDZjksFi+1tRxarH7/4SCkFldqq8zuD2JzOC0lJeWxFbbUUKWqPPzae/6dV6FDWDUyB6UaVNlleY/IkADTQ/0zY7RJDk83mzmnLQNSjWZHuRvU0rAIjUc25qdMW3FVg4v4cuxgMpn2qgYy7dplUhkh+wYhAdldE3jmh+pmkTaPEUqz1oZha2dcPruGuowHK7PYx/AKhORbvmIFndxbKPvKyi4Nvh566CEBVGpYlVG+JW1EZnXeB717Ra6bWQVE7S33kFJKWypwcVrug5U7SnZsh22tVGAHU2fwrpsa6d/UdmgYPHtpLMdOJBASENMUVhl6RyHDrCbikQeynEk1SNUJEXjghH9KY55beiqlych0D6kCZq5dQy7yfOd73iZkcb3XHoQE1JoPCinRdIbD7JHYv6DGy548c49DGPpILDDSl5kOx5CsiBWw8BErIQwdSKByJMl39VX1ICSAHGW11EO19zxcjzg0GHKQUIZ+iwj4/LlXXpsypM7jvuGZhQpytRQwp9iAWTbqUiN9xOlEM3YgJMBIGrcMD27IcrMcGccRzTxZQtlOBVyD0gfrkrXyzGpMn88iVp6AOl+1KWOkv4fc21Z63DtDmjwl8RMICaCCQoaYf9NnqoPXNu0sHS3GZgzcs1TCC6x3F4bvke1Q/pw274cXlj1PjfUh91b5+dzzEoQE5Gri5npg+kS3a9eBo+i4Q8e5ZkJYoO9cTtKtMRA7GMp1tZr4LZXIxIHveRASEPXA5xzyZJmcFTjl78fsSTgpA7I+r8UDlwamlBlLzgbpSr4lD+XcfbcaQ6otGrsqDMYCue18cijfcpWNVKFm+V4PMs+4Hp1HTtKnHtSmzzlSpt04hiz8WbDBzg/uBLKnj12Xw00ChESXFzPwgocuy1A2cklKW8yQRKFIV3oq7brM0TW3vA7TzJa9qJzBaanVBy34xrkqF1OjpeXtOSJBSABlWGvtcyA+PR2euWF2RGZSG7UM6fGZYg865eGy3Gd2qlaG191+xyqyR+ibvU+G5rkq6BvXUnbSwlCs9HjWJXpIQI31z8/EXsRYoFelGhWKlNoCyhyEzQzbYVUGibcrc5osJR2WyTGhiKkn5et37i18acHYVYGQgBpihm2k3AXclCIySmcHXMzHC2Z9cofGPLeo+XSvk0N4oDxLobygzFodzBWeGhl2BSEBVRQ0KsDDbKjwcKuLXX+TWwPL4JUX48xR8gDffi5lISRe6DPumR0xx+zVHmSkPIazk8rDWNAHdV3oDbr40PVkLsHpnB9ylahaV9n5ODHkjoCZ47Vloc+pNtuEVUY5/uBZNuxO0rPJsRRvjyyN5dxqC0Kiy/aPeAQhyVVPYgxccBb7UPV0TuUiKxDNmnYWTQVEGrrXYhll5z5r15lhAPjovnEtzNfpzohuDhTGTWDLc93bKNkBFFAq8n3YZcZokx1M8i13WDHNLNckR2NeeMwWMUtpR2U4DIVnaUlFvl5HbZdza79HEyn2mkoLz3X/g5DosnZBVHlj5tRYL4Z2bgSzAov6SplxqkBbm9QIP4SQcgQ+ptdrSWFXe/yBO6okzFANSMrIQUiECWzPw2bcaY/L0Ry9WYUMTBqypHsh6xufdSMqY7mMa/zrVMHr3QU4Uew1jlGzjGcjP2EpT6fOu4GQQEhFTB055fG2OuJQbI0MLGRTqmxAhqwyODSUVFpyzwWHewY0NUvByiK7l5a/I1KNb0FIdEmFXRd4c46JJMISCInhK3MeFrYhZ1XwgIp1k4gtWeXavusr8GENCRpqy75lRB9ZpAZAIKRrZkcs0T+NIpbpdbi+xUsspfogKvDvsIRMV9e81/23jt6jBTwD+fHGAkZmCAprytBlwT4fCAmIzjpCVVpdxgPZhwzVQcuhLOP3xxqwvlkTcZfweTvPz8cDXchD759ppzkkXWlubNR1nCcEriAkIOogFJkmvEWBHpI6oLEqFVJNDgX7Dn3A7ivdcG7okCXznEuaDH0MlWkGSTTyjIoGt8XqfAwlBmOBkpJvkSkyi42eOgchSTp2L6h0kMEyRcFDRaVh56ngkxuniBSlH2toKJY1FOTYgspuMwgtsDEWoMLOB1OGCfuSD1T0ZsoGrm+XsKk31FmjRlYtVt+HjMzUmGXbrfD4/seIg5GVaM6fYK6OORxBuhIEDkIilOsylutMHnmqsVXgLSgYu8LNdJbxUJUef/5afc8y4YBXhp8tPO7nMVOAMlJbPUjW2FmxXQ2Srd8GQqLLSYZDsqMpk2Ci1FBsa4RUQ7Hl+5llRWHJerUIS5hDUwHZ0bbflLLehDUc0MidCVJ3j9/o7/tHBEICSuIVQSSqsmKtNcluSJlsSrC5YZ5Rfq0MSVnKOSHkGFruZRkEHF1jLt+8cVf7rYBG5rxeICSCy7cj4s2R0fCCLg2tlexKm7D6/DsZGVDkyLxTSpG9oZnuQyS5zHvljuq6VsQ7pr6arnc0gpCAWNw9D02VEG2yRu30ax3MrHA2KT0zFlmRaJVDsSYKEPr2cBQHXhVuKx+KnbKgzrDna9i8t2fOwAeEdK3sqNupv8Ej9xqpjCsxakWyogLp+fR0amV+rs8cQo484LP0BV0RWiKkqZGdXlzjjDHmvl4gJIJDA+VdFaEqlirGBssrLZRwZOU9WaIQ8SnLuo111p0zEFCNlXxbElxsyeiV+0VASJB8k2GfSWx/Q3eovDI5PtDFBl5beQ9dQnlXJuyIUp4RfGym3OXcdrqDC/+eZ8WrxAuDkK4VVfscDM/MWUdK41McqP4fSgaq4OtPFYUwKpJUfAcxleM9pXxe3ljJjjc2E1UjKwYhIUvKtojP54FKKaeoAy7vYw04TLCK5CsSdhm5VJVTYQJmyLip1kgICAkIlnyPBW60saDvnjr4rqkS2a6q2EPSrauObcpzwzpsVy80ZQ6GVxCEnA1TyawNhEQwVS1sKCkryY2P1qtThQhJFDBu9d1iyhJWWodYLnWZCKQ1QmqhfGhT4yrKLPMGIYGQqGBdmO1QyyZsjS3ac7DNkKmMK+d9h6B1goaz3D+s8UpKjJ0YCAmgvQwlWebyETuxEk9VKqGV7GFIx/fFEvpHuuyKadYeqBM4a1NmD8jUwNX0Xl6lXxyEBGPVnOW6bsd+xpG87GQhopaVo3ZZOGCQjug9Jas3kaBsaHCd7fAeekt2JEBIQI0Zhxz28SxBYUUXm/eSBSNqtSP5dpkMT33vMZk5Q1I7lvG4wTZINdI/mmq8FxDSNTA4rFZko5JVdtLBWHWCz7MlJEZva5lci/mU4e+pgj0g1eC8z96kSPQWMrxqvAEQ0jVwq1CuYzuUGVs82NWO7s01y03SQ403JlwzV/8otV+me797BkCsUYKURPSo9WIgJLpECYnvZAjK6HoZUg5z1NjrUjOiFg6X71CClI4DeZvlp87M6dRk4uK2QV1mX0sQEpB8sLSmHMu9T2hP8s++0GzHjG/yGFhVmWZwuEbundrTaGkxXyvGqryWZx0ICbD5zNV2E6cDEmCurE4W7uvUOKRkAUEDD3DAyKFSZCcaIyglaKi+rBCERJcYiOWW7GhqeKhP0fGEAXLHGSRRaDcOeQoOYjNvl2PCluxSVaGqwXLw3v2r7xaWA4KQIPcuaTFTkjRaFTSoCu+bBewOqnX9Uw6z7edZfxZmIKQSgYNqrDQ6Vgxa+xZKmCAkOr2g4Vawue46JCUEJEUe8q5iRM0o3FQ2tKSmAn52LuKVezfwG1HZ2c6ICYQEUOb5o66SK7QqcEOrStldza28spAaaqxIsEIjOuAJ95ZNfq0TM4gTLcPbo/9Km+vbt9KjBSFd1zXgmZmQWMXBQNWosaqqoLBjBoumV+UVBNsImxU6zLazR49MP7trrATMdiKjL0t2hpIdUE2y+zrAHIVqZAiUGpOq1+of+UbuXWL2yizE22VYVd5SRtJSsHp3CJ6qk/QfcGafGv2Byl0h7//KLt+1xSPc8Rl0fcMxQzDTGWabrup/SAWEDF1rAR8yJLrUXEFJOafaYYfT0dy+ZeH9RLWuv3I4cMtMGdK6f5RzgaRqUGVXM8jo5+yIVV7WCUKia/vX8QMNlB5d8u1D9rJQaVQVFMW47p8tQYpMn2nbbJ8KjCm0REassvK2d/QIQUhA1uzoVtm6hlWMssRB3bHFgeTBvcdQ7FYynLMRzgrPzHG6ZuA1GAKNJkr6ICQ6rdybVc4uag5qiouaqtqsfEoQEgssC8e6RchK165V015VsSd7r3ytQUgEqyDbuolXRc+zK0SxvtdBFfz5Y8X+EVv9umXKvplHxC4OHEC1QEguVV2OLbwgJEAbBfETyKXZDlleyehbFVJGlZgXYR7EqivpyUIZiygQNHC6Xk+538ytidbOBxDSOTOkPRyyWSNKNmq0/DIWUtipiptDtzNCPEOph+1QomUH8pukTCX8++Z6jobrOoGQgJw3dr/DLp4SKiF2MJeGGmUZXmkvlK1/xCzZkShQmq1VQtpzWLbka3P6ezeGJTtirQV7ICQ6XbmOnczd4GibZEvasLBK2UMfMeMmCpXsSvQ8j5AhqUJ9o7Wkm++9/wiEdN1VE0dyaGh1I2zK4jd5oHuIB5aFZSFhRanRgdYGrruCO45um6DhYdkHtfvzBusgOlXvqK/gNE0nWblec/1ESXJVO4hiWMZ7Szk8F+XFTZBjcaffzxuN9Pu+EW9xXQwIiS6xaqJ0Ol6qh8ROQqqi4ME1VT4cO8N7SCFGZfhvY8WtvqIx2XfK+7ltRAwTvd39xea84K3N96Fkd54Iq99pdXZtI9LW+0esomBF7dBfMS1iVAU8F6eKBNDaszEmVEruGmIXHuMDICTgUIvhapYdWKUmPlUQlYwHUYENHoFNrXtLXUgUk1PUsBUxjJr7r9Y8G6FkR5ftH7Ed7XZKzMf0ByQkRvXVezkX4X1HfIbUUjCzZEfqZOvCQ/qOKkPfSAWoFJvozSJDotMYqbIDO2T79ipU44KGrrI/oWyg3Ji6NI/tQBCsoawp1z2t86kzuTHwVhW4ICQ6xexRv7O7gbzYrFHogGdPZQg6p3qPRX7vr0KvO1L7IpOWzoBtdvugt5Bhb2d+EBJdb025atDBl1H+bKPl2aTO4W7QuuR7iPg3Ofbm7DG3JU5IRutg6Oko1bHMWS4ICQi2Vqnd3yiBqWFC4oUVdiX7aT5ZdqnMmFV0pG+x9GtSLcqAcv12Y6/t+nUGlw0CIQG5+hbshCWwI/XBXH5srNDBLSvuPqKC9ja1Mxh+EpeSrYhhcWKQgcFNMw4uUNnRocUMd4/J+hpktER0vHDGxQ/qsl5KxagKzje57ptc5TpddjAdOJutUV1gms2viog+PcictWxrhQyJDu3McPM8pEuXKHQ3tUrc3cIPlOWVnhEyLeWTBbI7Re8ehEtUkOv1+Q7ltO7g4wJ3+r2IwbbfyEXGEwgJyHEDD4G9F3kCtRo76FLEli2DtnJy4dEUF5lef49MhTV2H7GIe+2m6bk9I8VCTZ0LIKRrQJ5EPi0PatvU6tyMq1zHCs0etbi5taVdSMwxa8Q00nsV+Ww1pThED+m4GRI/KSFxj/XZruvCVqWf0iWgznMOLDfh5RqmNCmuhp3MYmmnMYludd+0SIQDvRftbcurj4Dnu0mHbxASnX4R3x4SV2UgFplxnkd6WN9wS0Q/FrBIKe0jqJPplupN2Za3lXCN53iUrUGZXJHRdvB1IaMx4XoLlOyAHAfg7UCS9JwRo/DwVGOaX0vd/ScR/ch8wLPC8mhWMcsWln1Ha9IShcqFwN8HOdzgMfigcJeMbYY0tjZKAUKiy7g5HKEGn+IHt8hef3E8aP1MSkPF95tCgF0hJ4MtIYjN4HHpPl7JzO8Mz2tnsASimYheEdd7aN2xAoR0TIRGNnuU7KjAkkHyVBR+zMT0QXo1GJ9J6esAUX5XqGzWa+S/oqIFFT/4vVo6uLvP9+j2/nrOgVeqElSCkIBcD1NIhCQP5PTdZSxRiZm4F3LSKZHu9PcOyaEEyndaiZ5TGag8bZlyElJ3YkeRUsO7E71LdTmEMU2eCyCkY5OSPEE0WPowUqsHeTQMGbJGsyNeaFVAFzmPkksQgnIdRY1uPDJu5W3SYBaERIdufLbep2KZVlmXXoneZ8peTDMhojFHgV4zy6IquWSzCpnlGQPQz8T7iLW4bgKERKeSfvOGiEtVGJJkiVH5rYJ7gshYYusKqfY6R+Zj8s4bKwwSK0JgSRp595TxeksQEnDFB4tnzga6BPL+aXHMFplmwVTGAIAVIqRtuUxHNIOhfyEPYLNEBxsU5x5k9Mo8uN3soDwI6fxODWrHh1xmtt+ZIh/Ib8uag4+IB1RHFkt2pMsuusj3zSsIR7b7tEpaIbHMwpUzqOxs8vrPDBt5u5bXTRCcGugsCpzuAH55PGO5LsZxQme3kkpGpvc7zr9y+c6xAs4bOrLZquu6ghlMy8OwjNoKLB8ZSqS66y1aJiRkSMe2FmnpQdM1xruMBwKLICObldBnYm+HG+TQqvAhmSK93m6G3Y4PMEO5LsfnYgmLAOlifeBcO4o6QyavQEgAZV43zU7UEM5dxrGV6cZExZKpSSwzqQ1d36fKuLJk0ogZuooejHvdr6qRe/5e2BpqKLjYEYQEGC1AbKn4nhEpy+zN56sqNJHRK5GMTIf29mBXGb4DZXHpyBUtMw/371ImtGNilpqblFTlXWbfjmutMrxGfyQyIkIP6YgQhRe2pbwvsXkIWOYlbdzj0P0yPOgTvW1XVIaAgFeY6WAVstBtdjRQvb0/k6F8tHcApQr3zwaPisDiZSczLl5s0t0bGRKdepJbGm5uVpGUSjaxmePA/WHZHfTMWJcni0otV8kuZ7+FG5wZREU5Nm9oLb1pKd5Q8LPf5mCpRh+tM6yGn1p1aAAh0anmfaTF1qVmmq4ixQoskZAGes8ZmQ7UZ8aV2zywXJdbRakiyU23qlwWIkAf7zwyBA+sgoKUWd5jV2hdzK3SDjNmCC5E64IGEBKdZpWEsuyxad1clTtKSb5qOlZosNDWY/FVvKkMm1xzOyOIQG85niBf7zXZhzRE8jzw8M6ZabPMr7tkXYNhU+tk+XcyYxa/+OA1nR2BkM6TITXfrAx8eEzGsUxzcH1bDpFHpr6RqQ8zGcqUqWWpnKUzbijfyNWf3wvaNvUaNdnkWATICxOSqrANl1aLIblh6NUksEnp9ei+7+cRyAiERIeVfYeYXvKKdXpuyGBC/s1oiRz71cqIHxYyWnYivaj8hlVVQNbOMmVa3LBjaglglgVwQ0GpNDO8vrQcuqWzelXYzXxNRp2BjKZCnnKdZu9Rs4OwBJXd4bOj3uKSoHZuGoe6FAyGEpiwHLBfHt5fJVYz3zxXNijLQTFlKCnxiEPRpMgcCjsnLO9XadzFXZmK2ilDokyLJu+GMui2n6kyZ6M3TYDXtLIOGRKdzqFBNbKgTwYerjfNQZVSWngY1j/kCAJuBmWWTzaUa+A0dILfJPUWqx5O6aHRbYa+docw9TxfVL4Pqwq5I9wNM0bL5xoLXW9uGHk4THYEQqJTlOvWjXVWwQUhNPI0Sb95ZreJUiuZmcEPz1Ry6hN7MCxTj4NbnComw58LS/8uNrBhgWWx1479UJkhiza5LzzngKnUQK5OCDOCkACqKADYrgUQOxuxsgALE5sfX6jaaco4Z+T7XkRBAuSWzykTnBnUqoRjcoEeDZ9LZZx/2ns1hMyssFuCli8y9zRNZWSZaZfYYCB3AiEBNQ984aHA6xozkeQWE08KXK3xpN9s+lUloYayHDAisdTGIl7TdzhSrsioN0iRc5LsoCnJykL9k7387NiqZ2TKSB+Fs77OMLB9mN4RQdRAZ3T47hw7aFQlx2/miD5NZbwpgJDkapOmqrwi4GUphUyGazAl7kGSgaTGLO9tMGQuU2bZd+84JFv3WfT5GXcyezG+IsmIZXD1mI5ISMiQ6FQry3kDKyhSlrQpi4BAt8torECyJguWEIWYCCSTVEmyye1AWNZArNVYMtNwL/ewltrDiZtlktTbHBgec+auMmU8IRthl8oBIUMCSm7abH01s/LwzussEeXNo5afslgv5mC4RZS1GO277sBEBtLiAiEyb+sdNKsmRCNGqixDKfLLEgC+AghBJfhNMsNQ83jUQXkQ0vFXlvNGSiC+ThLc87PY1jrLSp/jbuizqMY2j/oswhOW7HSrxmIFVqRIT0JSjRNSZyEjORNRLTHBoLnOKsOmWULJDoghpG3dXxYwa6TM0mtWwNG85CJECtxHlDrPwhOb8J3FGWEwEMVaEMIsvciU+ScfNZmq+P2yyO/GtYX4lUlcwSL3iJVSf4KQAPJZ9zB6rCcWFUt2IsJpotacSKrp6+RJSCpyFsxWmp0Comadus4kv588fzbP5CZSipB4oDozdBvvQES/Gr6ftcAm17Az8/ieTU4QCoQE1D4cQw6pmge5dBxUXQLZ1bTP5zvMdbBEHztuaHALi6v66HlAqsBFdLFlJBboTPBjJoq/zr/fCnwvi3eiyVniI3EAVQQMWNv+fDraICyhh0RHHYjdq96eQ/rNVpE7S/i5U0Uy6hJeP2XAkhJ7Cjwg8zLtiVKZg6ecw7bLYfzDMF5wT2jq60Yj7hb/xIWMROWZKJMH4SGVdSAkOoWhqtAcJqrCOoPYKfhbQLkvtgdBBY1UayiXugQptOkamzahToEZH0/4eyIjAQ+OlSM808wdczihT1R2xxCzkLHOEeJ19OyICCW7I0u+x4g6OFWUfof+mycR/WKRdKuKYgad1HuskB31CWIRHriRtISzhWnVhMhk1ePaf5WrXLpYAQ2WEttnRjJinsOuJoWfOkN2BEI6BoaAurNqYBYp9KDZqpPUzpYyXUDJybcEwyIHHFOn9V39uByu7VvCGDxVXyEiBFtmEJPNKUcp7NuS0Y9z4CQzi5NcRMUMmTtZDHEJJTuAMvcyboHyZ9Vovysk0mQ7KQV15a0pMPpUFpJWAas4QkQpQ2AzXxSYpQo1+GSBfdE+0DE9Zhj1bvke1usjVKW+a7f67gfD9RVnyY6QIdEhxAyhvmasQQIly/4i4SlnnXboHanIA0gF9r96R3Y0eZBoiOT5UcBahxvcIcYMr8EK9EFV4Pt6FHSUNz3P3er7/TKoJD+OLPNGhnT8dRMUUW6hSqXFG/mXnSZDZjTsRLQ6MhWRU+8y8L27on8ZKLO2wedQ5REZqsk9vJSbdeosU8gh/qrgfqAsVlqDZezjFKU6EBIddt2EisgWWOH3+BUx/yEMy8r2ivbuhoFSlYmQTCW73kLCPnLzkFLWk+LLOzxCkJErcArJAHOu0FisqqYKZBSqTj1VqY5Qsjs0IbXipcYdDeAYRwexk5P6LaMnGA+Ixu+O70xlyo5CDrBQUUMXMbflawMVmgFOmZSggt7ihanRWb/PI1sEIUM6j9zbVZKQFeaQ2Mp6n0eqiqaGRBl3Mq/6LjngektU1rGAUlaqpcwU6Brgs3JDZVq7spWzxww+k8atW1a2AfP9jKckIxBS+4QUozYTFXpF98QttFOCqSQVEDL0BkVVrsNlq5hay5hTbJ9YoR6IyjA/NSY42PuMPcSueDetbFhfq88dnvcpgIwOPwBLKNnRWfzrYqJOkamx/E1vy5auYDTIKmZO3JAdvRKvmXBkqX3AgKdIlNjH9BpC5sBY5Cp03b/bktSQuVy3WA7dLOT/3HGgXDYgrkCGBHiXQWKVSzk80nwO0GVA7+7YfBpaciwldrgZlpu9CmWWYkWCPNGs1iUVT9kfxQLKvr2hZ+ardGOW1w7NjkaPVeMsMcPaC9MZRQwgJDq0f12swWhXWEG3RJajY5bI56EXlbKju6V3lPp6y4HMNbLyLkNPj3v2n56RmR5LGCT2LT8toobO4kwQct+avjfusAFqZeOyrR8rEtahg5AA2tNks8tkOOnTK1KrjEJksKwxHYaswPW9F1wAKDWExAIjftt37qM8e0VmeizgO+CR69BdfSURaEFlMopdyswdtR14uqT/n2ebNwIh0eH6RzGWL7b6P/c8KGyT4boG6xjgUSY8TUJLix0Gy6G7zLyk7l6SEX+Xe36XPqWnB5X3ImQRSxp9fyYPNOY1lem6hp/zL8u9mOt6EkQNwF6CBpOCzVfRxOnd9HX1iwS9LUvGwAfIpxfEKmSfN0evYVn69mtkVhOqgPuwHKo6Mh08DmiVmKXEkteUcTss85SzT4bMaLBk9XLnzOjLI7CgK5TpQEh0SssgV59p8BBRfDtKQXJ1gE4RpNNC2eEW4BjdrQi6RIYkVn0eHzFH5yEVfxaSBZsyyi0BiQy7s3wPY6Ep1dlWRyxZ/YehxKcqkdG3oWR8eYCQ6DQODS7iskmEByL66SCjcX6YHx6zMSzhkC6psrtFrri+RRwg0uPP19fSx2x08PC8m6je9tJpU0ZWGWTJixWS8BBl6ErYNrHHWnijdqp8/AjMulnjZUcQ0gWyoy5y8t3VCOeah//n/JC4ekUfAX0VlmB6yQoRUh+Z6dCq3n/PdLArR5Zp6i8N5La6ERmCIelZRmYbAU6obFoZ7v9hJcJRnj5+S+bxZXFwGHfaorxkbT8jnDlY5fcKQgK8BQ2ph+F9dbAsvRLX2oOPCLUWSzC9ZBn8zExZjs91s1kG3QKX4NmyTRGwJ8clC1YemWvIvcM9v5duQ1RjpsN7uTe/HN/7IunuHOMJjx2Vat2qRMctz9lnY3ZaBJUdQI5DjAKcAoQm01rmg5SjDCBXsmFVueTILBEmRarfeo8yybgpEelKK0uW8koYbDZ9lzYRi0sy/pGxb6SbodI5n/eboVgR8R4mw3AsDww0bKXMKeB65xTU+Po9TpudRj2hhwQ0niGFrkGw1fK5Bxl9Riq1mEMuzhIyi6X+/tNDfKGLuF1k9LHJWh6GLMYnS7pbXtMkfe/IXL76dnivTZktbITnYO6QOFCca1UECxwoDZm1ip0t+jk/C9whQFmTkbCU20FIAO0hZhgon0U9RZBYinmjSzSgMjTVF9m2Lyl9eYo1fAUCtmVxtj5GyCzZVlU3OIQRVGFZXLfKiAaDIW0J8kv5DE+LSCY0qyVP94+f8y9X0PehCfpyDWaDkADKNbDZJQgCYrOq5QFJLf0MFeeLuIfR691BkMsAqQqU2feW93Or1FNUBe1kbO4QgyZLVAn3jW8vLXSFuMuIVERUD3Rig2WI/K+rfpbrff1iyChNz/mN0EMCqC1jxdgsqQvsnVCFCX+K7L3oXvPH/P5fnvZA68/98DB61fVTOs17/qosz30WXEMgDb2dweLurRLu7ZdjM+pj9VknRwnTZiXk44LxY0MWW8stthFzsMDv7OFxPYadV7KAkABrNDxFNFNda59zr2e+Jda6l17PELm1lm8e9ruj0Z2SXSxlO7GKkHmi+o4FEsaLyq5CCLk/n4mv9VplHHyTdW2zIuVxoH8kfLe8wNCqNARNNvNhriFBAUICaOcNsTGHc185wuYJZYXlAOgTCW0hoJdDVScDyYhZSF8FSsFNwQWLUFyWlAIrQ4ZUahhXrPp4bJWVSENPjTtKYioh+Mt9HcfAUqPJmJeDkABqZCBWBMw7dAEHDmXc3RT7gP8IeM+To87vkgCH7gdikXNNPu/VVygRu6Y7NaKfPIOMZ6Z7SXlkZy6BimpEFKBWZcMpY3/51Mv5QEjtERKLUGV1K7sUfjBl4FfgQbxkBl8OpZtteHTK8J243udjdaB3jsh8CFzYJyodui+Pe0pUIEfy2LEVc21YAam8WEnZRWaFLEcPCWgBwvGQfu18s/psLtVFvrZZHdtDvyiuvgM/d0yJsosUG7w8hy9DVplTRjcECjB+vVmUnw/a3wE/l7gi9B7UEREVHNnortBHAiFR04aq0jJEefdYQ/BazY+UiA5ZZO9ooPDG8bocM61IiXlG+8/Cq98XohwDGvBD4Guogso6Wz9mvVdIrT7rVLGU7dPXmjKRzsty7WsQwmVnkUBI1LTCblsTZ6vZGtdB9lgR0s9EexbbgdpHyMJN73+yiDsWBZbclDKZp8IpV0/P1pQXAesVeEQGJnY4rBZvv24jNpCVgrQl8JIFrH1MJPzY+Swwye6xwhyolh1xh9dXt1KjhUTqwjCPxDJJvXMd9IsUexkwZZnmnJ6Rh+fgSdqTxWZIWUpPMT2/F+3bpKcdysGDZwAV4vpwBAdtdaX5IxBSe9mRycNuOaC5xxbXyeAkPZG7uV6iyazz+OoNg5XPVRSsPPovJhPQbXQ/Ftr4qlalQBUgn+YeakDb90sXEvl8URhZy4KzgLUD1NLmryAkIPghuHke/C7XAWFRkKmEUorpvTBNJscNajK1ERwoyxQ989jb41rnTgHbYlOHimViKTDHZzkqQoeNXwUXEe6RGbLCoxoELzsgVEHUecxd+Ox6kZmjrZ7MM1O2oU2djHo7wW7rT6hAFZzM/PlCl+vlOkTUFYYiE+7PR8RiQNXw5+4bzt6QIeHhM0bMz8CDkWnmh14R5Dk4Fs/1gT5mvkTSrz4v97BGkgVcJx4B5OBTVqRKbgh0QP/GzlN0Me7ku0iF5q24xWdPWDJnNl8LCUICahmKqlVWoQL3zvSam/8V8cAMlkMzhAhM2ZSP35traDVWzHC3HITPTNtzqTGrIGq0qe9zXWI9CVUlV/oYQmIB2VOvuX8fOwpgCCU7OnzzlgfUyT8i7VrGDA+fbZX4M2LNugostXUrhdStgPmorUT6GSkHTo1Wr5gd+ZqoppCRaJSQclRbvg1KVRASQD7SaeZpR/OZee9M6CyM6e+/NgQgEreFjpb323tY7bwyl0tk4goQSixdiQs+FzJg02rs86AaK+e5ytClZgRBSMD/X/c9eDyYnxlScGlY5TxkUP+MEYawriFPYXGG6D0sb3JG5a+d6vKqgSFN2tEy66HZqPrKZOgqLZ5xHbXVP7pMZo0e0j5R0M2h5IoRLvg22Lev6fvwdYYymY58fFRMMvLP+4Jeb9KyPmAPvC7YO9KNA3SrjFqdvHxPGRc4KhASQI7ynK+zsyywFXQyEBL3IIibITsy3fgyMXoTlbfrrodP+Uq9JXdQUF7e0yxi/QpdpIw5Ge6v9R6p8aiiBhBSvazoK7A89iqQcr80xMI8CMm08G6yvEeRKMkWEfYpqR5rkoh+SRgYzkkqOIhpt3EL1uD4h1iNHCgMxgKUIOn+DiSjUt5hpgO799h3xALFA6kPTcw1eFHeZXG048+qZWAKHAOvK7h1gJCoeInuO0Lt8ioYHcvA2nVnINPR8R5togXfvTVTxLroo9hC2TIgdUGrIEIVxbpc8hLZMgip7CzAd6RqZqq88I87yhchvSOfCF8W8G97NZhRmGxglv7gCKk37SmaUBXEBTn8E8VVsmUQUv4D6Ebv/UO3yDkIVfjm072uzQ6IJdjniAqfTxLRnxqVR9tmWsTG+09tZM0gpP0Iqaf6faQOakuIGnIePN3KnduntDQZZmpKr2E2iQWYZ4QvAhQ8r428Xa4+ew7PMUnvAUlxUJ/CJRNiV3J0pvaHb1lmYUttyTcIia7dJxo8vNXU6kB+WQ7b0oeSWpGhrdex7KPpNdlRqGqtjyw9uNZWt17a6j1dOEBC7RHS0Xz9QEgE9dwtQD330JhksozzNxTYo7IRUkfv/lcXIPMuITYwDfPWvFaU0BPoQULNE1ILm1ldpV0JQgLIYe9xC1hxPQY4NoudIq5lQFaR2fH6tdPq7KMRksviSICQqJUVF6byNat8n0sDYT5ASIBtHufL82aVjnUFvYHQ1E6R4bIFVhqyvtdOsmpx0KDlRhdYOX3BPWRUcM5om0FfTm0JQqKglco38re2tynRTOsTZKUbcOllbd/DzUCIYkc/N+U4+EWj2RGLmE0C2lHa7RF4fRJEDYDHAXP3ICO1mqZ2lWQ60pehZMUHRAbKvPcqG0jL1lV20MVyQDvfldA8ixKye8IcErVZevmeCckV3XzMB7fvMCerPBAb+1rPnW3spWVeq1UDyRcenUMvAuRH3CWEDIlOX6K7F1gnTg6LkJolgqfjM047luq2Gdptc41arq8vhPSNx4iO2kf6crhpACAkqrmv6O6RYcQ2+llDB+fNkq21slMlRm7eyrXtUNY75Kr0pawOQgIh0V7LsQZyb21UqwakzDyVrXZ4GLdzPmoVGcJtusxhx3dwAgDCviOF+x+ERDuviOCe68SnAiaKeyh+lqHVbrPYCw3dfJldbwhIQEgAAELSwmeL65RpaV5nmT/aIyIbN9tSAcpetoPMmw5pH4TvjaCyo4pWHR29nbl7j6b6R6Z6cmchBrnTA/kEGRW7z2TASnhgnyxWXnkHETIkaqJX1Dv2ANFqPcCz8MI2BUKgqw1eLvZMDxx8Tcwi8Z3HMIALEhInvYM1Gcotz0pZi8ChdNrD7mUp03JkSdRq2Q4be0FIVMNfrPeUGJcoobEGHBoAql4S+lgRD1v1J6Dkoqb7fwAIqQgRLb98Do+SJRQ0uK8JZL/HypCwQh6ERCXl3CzA3FAWLBcODik4HgIAoF2Upotd0HSlleEgJKq6yfXuSUYh+4ooQUzBLH/Wg5AAgPbq9T1wGUBIVKg/47vJVa5UNmMFQQV3ZHOIzAAAACGdJCMaLHM+OqnnVFHhpgqs+AYAAAAhNZgZdQFktJToaq2Stk19L4o+zDwAAABCOjgZ9eRn/UP0LtFNO/i1KYdLAnpHAACAkOj4rgt3j8xIrixC9rLoYXAUBgAAOB8hsU2pjjxNUdXOLhFYeQ0AAHAyQurobQHEC2xzpULzUD3ICAAA4FyE5FOmkzMRtSKj7izZGwAAAHBAQuIzGfWOLY/Pg0ipIWYAAAA4GCGxmYhcO2QWh251oM8FAAAAHISQGL37RTeyl+hq2P9QxpKdRIYEAABwDEJinu4Liw9Vq/tLeoON0QjJNwAAQPuE5JMV0cr+Z2xchIH+EQAAwAEJidF7ZcTg4dD9eYB+Ebd46QEAAAAz/pHaK2/98CAjQe8ynTqIMlBHSJhBAgAAaDRDus2ZEXm4Lgg6Rv/FtHJiAiEBAAC0R0i9Y7ZoweK6IA+2EoNjIBYAAKB9Qrp5OHUv/ZbnAbMKCBoAAAAOQEic3ko65ugVPVebXelgBrDc8JlQrgMAAGiEkBYLIObIjF503G2qnYGQsKYcAACgAUJi9FbQucp08uBkRGT32wMAAAAaICQXGQl6zxfJgx/e3EK2AAAAwI6E1M3ZkY2MHicpaTFLuQ6CBgAAgJ0IqaPfPOmYY5ne8yTXlRsUdiNuOQAAgH0IaSnRuZwXlmV6dCJCgjsDAABAQ4Q0OMhIrcp0Z0KP/hEAAEAbhMTpt6FXspijTickIyJ9uQ52QQAAADsQ0t2xOmIxRz1jxjBYFvIBAAAAVMftu6O3W/fN0S/6PPEBDbsgAACAnTMkHwHD2groSpAEQ1UAAIBqGRL3EDC8LkBGvYGQ0D8CAACokCEtK8dtGcKTzj+H05O+ZIdyHQAAQAVC4vTuG3UWMvqka5SsBsi9AQAAaLeS3R1kRDZBA/pHAAAAFQjJNfg6Xugw7i37j5AhAQAAFCSknuwL9qaLZQad4VpAzAAAAEDlekiMiL4tnm3yYtkRWcQML9xmAAAA5TKk3rFG4nUxMmIGQsK6CQAAgMKExBx/1l+sVKVbV65ARgAAAOUJSXqIHX6ld4+J0zXl3iAkAACACoQkPJbpcXpLwn86xA90gnJdbxB1AAAAAIUJadlj9OFRmlsT03BCYuos68oBAACASnNIIxH9Mv+uPJ3AFzdwfmJ1ncLsEQAAQH2nBjFnSn+asybhodD7njOm+8EzJmZYtYHZIwAAgB3dvhcD1T+R374jTu/e0q+O/UlHLdeBlAAAAALwX/7bf//XEj9XENFfiOg/ieiPHjLxPxPR/5j/tzrQYa7z8VNE9G8gJAAAgH03xm4zpge9e0wPT6n495w1dXSMcp3JqQJkBAAA0BAh6Up5D/Kb6TlKf8lkpgpCAgAAoDZKdjr8JxH9X3qX8hTZS3n/ld7ih37+O39r8JD/VyL635r//m9Q2AEAALRNSAv+Ru+h0b/MxMPn33X440xKf57/d0urwL/o3feizTDsv+O2AgAAOAYh0arX8pf5EOdkn0tic0by5znT4vPvaqfe0f+ktzJwS6QPIvoP3FYAAADUZA+JPBR5v5DbiohmIvqm93DtT8dywJJEOmD3EQAAwPkIaZ1d/BJgSMpnYvp1JqmBzEvycmdIzCDeQO8IAACAjleyI8OhvtgQcU9y+eNMRD29ezodvct7it79qtz4M+nFDK/5vQMAAAAnICSi39R4/4fe/aU/kp/v3SKQWAhpIaj/WP3cHNnRXSNmWMxm/4ZbCgAAIA7/8E//8qCDWPQMM8l0ET2fZTZoWaue0uv5q4YgX/S2SwIAAAAi8YeDvE9Bv/WW+tWvLnBf0TD/nIneIgoVmB2ZxAzYfQQAAHCRDIkszuEDxZmzLksGRYDdz68G77o/EQQNAAAAdLYeEgWKIP5C7z4Rp3e/yRd/nMnsz6vh3L+RudfU0Xv+aJsh/S9697wAAAAAOofsmxIXBf6J3nuZRoeCT2rk4zf6TUJ+05DOUq7jmp+Jch0AAAAISUtMH0T0z6u9TCO9y3JsJpBPMs86rQdv18TUG4ZwJwzDAgAA0KVEDRRRyqOZeF4rUrmTf29q+fWaf+dwZgAAAAAh5cBEv/nmqVVfiByrMEw+exKDsAAAAISSXcZV68pjBgpWQQAAACCkonjNxDRGlN/UARYIAgAAgJAOljF90NvYdQwgoxcyJAAAABASFXKD+CC/Mh7k3gAAACAkqlXGmzztiAAAAAAQEpUs4/1CbwdvXSaFch0AAABB9l0TzzlTWuaQppmIBC4NAAAACIl2dBoHAAAACCU7AAAAAIQEAAAAACAkAAAAAIQEAAAAACAkAAAAAIQEAAAAACAkAAAAAIQEAAAAACAkAAAAAIQEAAAAACAkAAAAAAAhAQAAAG3g/wEhEOyn2iVUBgAAAABJRU5ErkJggg=='
export const SIGNER = { name: 'Abubakr Mbala', role: 'Managing Director, ZaMarket' }
const SITE = 'https://zamarket.shop'
const VIOLET = rgb(109 / 255, 74 / 255, 224 / 255)
const INK = rgb(23 / 255, 21 / 255, 31 / 255)
const MUTED = rgb(107 / 255, 104 / 255, 120 / 255)
const LINE = rgb(227 / 255, 224 / 255, 236 / 255)
const GREEN = rgb(31 / 255, 157 / 255, 85 / 255)
const W = 595.28, H = 841.89, M = 46

const b64bytes = (s) => {
  if (typeof globalThis.Buffer !== 'undefined') return Uint8Array.from(globalThis.Buffer.from(s, 'base64'))
  const bin = atob(s); const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}
// The standard PDF fonts only know Western characters: anything else becomes
// its nearest plain form so nothing is dropped or breaks the file.
const clean = (s) => String(s ?? '')
  .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/…/g, '...').replace(/[✓✔]/g, '').replace(/ /g, ' ')
  .replace(/[^\x0A\x20-\x7E -ÿ•]/g, '')
export const kwacha = (n) => 'K' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (t) => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lusaka' }) : '')
const stamp = (t) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Lusaka' }) : '')

async function start(title, subLines) {
  const doc = await PDFDocument.create()
  doc.setTitle(clean(title)); doc.setAuthor('ZaMarket'); doc.setCreator('zamarket.shop')
  const f = { r: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold) }
  const logo = await doc.embedPng(b64bytes(LOGO))
  const sign = await doc.embedPng(b64bytes(SIGNATURE))
  const ctx = { doc, f, logo, sign, page: null, y: 0 }
  newPage(ctx, title, subLines)
  return ctx
}
function newPage(ctx, title, subLines) {
  const p = ctx.doc.addPage([W, H]); ctx.page = p
  p.drawImage(ctx.logo, { x: M, y: H - M - 34, width: 34, height: 34 })
  p.drawText('ZaMarket', { x: M + 44, y: H - M - 16, size: 16, font: ctx.f.b, color: INK })
  p.drawText('zamarket.shop  -  Lusaka, Zambia', { x: M + 44, y: H - M - 30, size: 8.5, font: ctx.f.r, color: MUTED })
  const t = clean(title).toUpperCase()
  p.drawText(t, { x: W - M - ctx.f.b.widthOfTextAtSize(t, 16), y: H - M - 14, size: 16, font: ctx.f.b, color: VIOLET })
  ;(subLines || []).forEach((s, i) => { const x = clean(s); p.drawText(x, { x: W - M - ctx.f.r.widthOfTextAtSize(x, 9), y: H - M - 30 - i * 12, size: 9, font: ctx.f.r, color: MUTED }) })
  p.drawRectangle({ x: M, y: H - M - 56, width: W - 2 * M, height: 2.2, color: VIOLET })
  ctx.y = H - M - 74
  ctx.title = title; ctx.subLines = subLines
}
function room(ctx, need) { if (ctx.y - need < M + 90) newPage(ctx, ctx.title, ctx.subLines) }

function wrap(font, text, size, width) {
  const out = []
  for (const para of clean(text).split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      const t = line ? line + ' ' + word : word
      if (font.widthOfTextAtSize(t, size) <= width) line = t
      else { if (line) out.push(line); line = word }
    }
    out.push(line)
  }
  return out
}
function text(ctx, s, { x = M, size = 10, font = 'r', color = INK, width = W - 2 * M, gap = 3 } = {}) {
  const lines = wrap(ctx.f[font], s, size, width)
  room(ctx, lines.length * (size + gap))
  for (const l of lines) { ctx.page.drawText(l, { x, y: ctx.y - size, size, font: ctx.f[font], color }); ctx.y -= size + gap }
}
// A row of labelled boxes, like the cards on the designs.
function boxes(ctx, items, { height } = {}) {
  const gap = 10, n = items.length, w = (W - 2 * M - gap * (n - 1)) / n
  const bodies = items.map((it) => (it.lines || []).flatMap((l) => wrap(ctx.f[l.bold ? 'b' : 'r'], l.t, l.size || 9.5, w - 20).map((t) => ({ ...l, t }))))
  const h = height || Math.max(...bodies.map((b, i) => 26 + b.reduce((s, l) => s + (l.size || 9.5) + 4, 0) + (items[i].stamp ? 24 : 0))) + 6
  room(ctx, h + 8)
  items.forEach((it, i) => {
    const x = M + i * (w + gap), top = ctx.y
    ctx.page.drawRectangle({ x, y: top - h, width: w, height: h, borderColor: LINE, borderWidth: 1 })
    ctx.page.drawText(clean(it.label).toUpperCase(), { x: x + 10, y: top - 16, size: 7.5, font: ctx.f.b, color: MUTED })
    let y = top - 30
    for (const l of bodies[i]) {
      const size = l.size || 9.5
      ctx.page.drawText(l.t, { x: x + 10, y: y - size + 8, size, font: ctx.f[l.bold ? 'b' : 'r'], color: l.color || INK })
      y -= size + 4
    }
    if (it.stamp) {
      const sw = ctx.f.b.widthOfTextAtSize(it.stamp, 10) + 14
      ctx.page.drawRectangle({ x: x + 10, y: y - 12, width: sw, height: 17, borderColor: it.stampColor || GREEN, borderWidth: 1.4 })
      ctx.page.drawText(it.stamp, { x: x + 17, y: y - 7, size: 10, font: ctx.f.b, color: it.stampColor || GREEN })
    }
  })
  ctx.y -= h + 12
}
function table(ctx, cols, rows) {
  const widths = cols.map((c) => c.w * (W - 2 * M))
  const head = () => {
    room(ctx, 40)
    let x = M
    cols.forEach((c, i) => { const t = clean(c.label).toUpperCase(); const tw = ctx.f.b.widthOfTextAtSize(t, 7.5); ctx.page.drawText(t, { x: c.right ? x + widths[i] - tw - 4 : x + 4, y: ctx.y - 10, size: 7.5, font: ctx.f.b, color: MUTED }); x += widths[i] })
    ctx.y -= 16
    ctx.page.drawLine({ start: { x: M, y: ctx.y }, end: { x: W - M, y: ctx.y }, thickness: 1, color: LINE })
    ctx.y -= 4
  }
  head()
  for (const r of rows) {
    const cells = cols.map((c, i) => wrap(ctx.f[c.bold ? 'b' : 'r'], r[c.key] ?? '', 9.5, widths[i] - 8))
    const note = r.note ? wrap(ctx.f.r, r.note, 8.5, widths[0] + (widths[1] || 0) - 8) : []
    const hgt = Math.max(...cells.map((c) => c.length)) * 13 + note.length * 11 + 10
    if (ctx.y - hgt < M + 90) { newPage(ctx, ctx.title, ctx.subLines); head() }
    let x = M
    cols.forEach((c, i) => {
      cells[i].forEach((t, k) => { const tw = ctx.f[c.bold ? 'b' : 'r'].widthOfTextAtSize(t, 9.5); ctx.page.drawText(t, { x: c.right ? x + widths[i] - tw - 4 : x + 4, y: ctx.y - 12 - k * 13, size: 9.5, font: ctx.f[c.bold ? 'b' : 'r'], color: INK }) })
      x += widths[i]
    })
    const below = Math.max(...cells.map((c) => c.length)) * 13
    note.forEach((t, k) => ctx.page.drawText(t, { x: M + 4, y: ctx.y - 12 - below - k * 11, size: 8.5, font: ctx.f.r, color: VIOLET }))
    ctx.y -= hgt
    ctx.page.drawLine({ start: { x: M, y: ctx.y + 2 }, end: { x: W - M, y: ctx.y + 2 }, thickness: 0.6, color: LINE })
  }
  ctx.y -= 8
}
function totals(ctx, rows) {
  const x0 = W / 2 + 20
  room(ctx, rows.length * 20 + 20)
  rows.forEach(([label, value, grand]) => {
    if (grand) { ctx.page.drawRectangle({ x: x0, y: ctx.y - 2, width: W - M - x0, height: 1.6, color: INK }); ctx.y -= 8 }
    const size = grand ? 13 : 10, font = grand ? ctx.f.b : ctx.f.r
    ctx.page.drawText(clean(label), { x: x0, y: ctx.y - size, size, font, color: INK })
    const v = clean(value); ctx.page.drawText(v, { x: W - M - font.widthOfTextAtSize(v, size), y: ctx.y - size, size, font, color: INK })
    ctx.y -= size + 9
  })
  ctx.y -= 6
}
async function footer(ctx, url, note) {
  const pages = ctx.doc.getPages()
  const qr = await QRCode.toDataURL(url, { margin: 0, width: 260 })
  const img = await ctx.doc.embedPng(b64bytes(qr.split(',')[1]))
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: M + 74 }, end: { x: W - M, y: M + 74 }, thickness: 1, color: LINE })
    p.drawText('ZaMarket  -  zamarket.shop  -  hello@zamarket.shop  -  WhatsApp 096 189 0260', { x: M, y: M + 22, size: 8, font: ctx.f.r, color: MUTED })
    p.drawText(clean(note), { x: M, y: M + 10, size: 8, font: ctx.f.r, color: MUTED })
    if (pages.length > 1) p.drawText('Page ' + (i + 1) + ' of ' + pages.length, { x: M, y: M + 34, size: 8, font: ctx.f.r, color: MUTED })
    p.drawImage(img, { x: W - M - 62, y: M + 4, width: 62, height: 62 })
    p.drawText('Scan to check', { x: W - M - 128, y: M + 38, size: 8, font: ctx.f.r, color: MUTED })
    p.drawText('this is genuine', { x: W - M - 128, y: M + 27, size: 8, font: ctx.f.r, color: MUTED })
  })
}
// ZaMarket's signature: the founder's hand, his name and role, on the right.
function signature(ctx, label) {
  const w = 112, h = Math.round(w * ctx.sign.height / ctx.sign.width)
  room(ctx, h + 50)
  const x = W - M - 190
  ctx.page.drawText(clean(label).toUpperCase(), { x, y: ctx.y - 8, size: 7.5, font: ctx.f.b, color: MUTED })
  ctx.page.drawImage(ctx.sign, { x: x + 10, y: ctx.y - 12 - h, width: w, height: h })
  const ly = ctx.y - 14 - h + 10
  ctx.page.drawLine({ start: { x, y: ly }, end: { x: W - M, y: ly }, thickness: 0.8, color: INK })
  ctx.page.drawText(SIGNER.name, { x, y: ly - 13, size: 10, font: ctx.f.b, color: INK })
  ctx.page.drawText(SIGNER.role, { x, y: ly - 25, size: 8.5, font: ctx.f.r, color: MUTED })
  ctx.y = ly - 34
}
const heading = (ctx, t) => { room(ctx, 30); ctx.y -= 4; text(ctx, t, { size: 11.5, font: 'b' }); ctx.y -= 2 }
const METHOD = { airtel_money: 'Airtel Money', mtn_money: 'MTN Mobile Money', zamtel_money: 'Zamtel Money', cash: 'Cash', card: 'Card', bank: 'Bank transfer', mobile_money: 'Mobile money' }
const method = (m) => METHOD[m] || String(m || 'Mobile money').replace(/_/g, ' ')

// --- receipt ---------------------------------------------------------------
// r: { number, order_number, issued_at, method, reference, verify_code,
//      buyer: { name, phone, email, address }, items: [{ name, seller, qty, price, amount, note }],
//      subtotal, discount, delivery_fee, total }
export async function receiptPdf(r) {
  const ctx = await start('Receipt', ['No. ' + r.number + '  -  Order ' + r.order_number, 'Paid ' + stamp(r.issued_at)])
  boxes(ctx, [
    { label: 'Billed to', lines: [{ t: r.buyer?.name || '', bold: true }, { t: [r.buyer?.phone, r.buyer?.email].filter(Boolean).join('  -  ') }, { t: r.buyer?.address || '' }] },
    { label: 'Payment', lines: [{ t: method(r.method) }, ...(r.reference ? [{ t: 'Reference ' + r.reference }] : [])], stamp: 'PAID' },
  ])
  table(ctx, [
    { key: 'name', label: 'Item', w: 0.44, bold: true }, { key: 'seller', label: 'Sold by', w: 0.2 },
    { key: 'qty', label: 'Qty', w: 0.08, right: true }, { key: 'price', label: 'Price', w: 0.14, right: true }, { key: 'amount', label: 'Amount', w: 0.14, right: true },
  ], (r.items || []).map((i) => ({ name: i.name, seller: i.seller || 'ZaMarket', qty: String(i.qty), price: kwacha(i.price), amount: kwacha(i.amount), note: i.note })))
  const rows = [['Subtotal', kwacha(r.subtotal)]]
  if (Number(r.discount) > 0) rows.push(['Discount', '-' + kwacha(r.discount)])
  rows.push(['Delivery', Number(r.delivery_fee) > 0 ? kwacha(r.delivery_fee) : 'Included'])
  rows.push(['Total paid', kwacha(r.total), true])
  totals(ctx, rows)
  boxes(ctx, [{ label: 'Good to know', lines: [{ t: 'Keep this receipt for returns and questions.' + ((r.items || []).some((i) => i.note) ? ' Your written agreements for the items you ordered ahead or asked us to buy for you come with it.' : ''), size: 9 }, { t: 'If anything is wrong, WhatsApp 096 189 0260 with the order number.', size: 9 }] }])
  signature(ctx, 'Issued by')
  await footer(ctx, SITE + '/order/' + r.order_number + (r.verify_code ? '?v=' + r.verify_code : ''), 'This receipt was issued and signed electronically by ZaMarket.')
  return ctx.doc.save()
}

// --- agreement -------------------------------------------------------------
// a: the shape get_agreement returns (plus view_key for the QR).
export async function agreementPdf(a) {
  const salam = a.kind === 'salam'
  const ctx = await start(salam ? 'Order ahead agreement' : 'We-buy-it-for-you agreement',
    [(salam ? 'Salam' : 'Wakala') + '  -  No. ' + a.ref, 'Order ' + a.order_number + '  -  Made ' + day(a.paid_at)])
  boxes(ctx, [
    { label: 'Buyer', lines: [{ t: a.buyer_name || '', bold: true }, { t: [a.buyer_phone, a.buyer_email].filter(Boolean).join('  -  ') }] },
    { label: 'Seller', lines: [{ t: a.seller_name || '', bold: true }, { t: 'Selling through ZaMarket' }] },
  ])
  boxes(ctx, salam ? [
    { label: 'Price, paid in full', lines: [{ t: kwacha(a.price), bold: true, size: 13 }, { t: 'on ' + day(a.paid_at) }] },
    { label: 'Deliver by', lines: [{ t: day(a.deliver_by), bold: true, size: 13 }, { t: a.deliver_to ? 'to ' + a.deliver_to : '' }] },
  ] : [
    { label: 'Paid', lines: [{ t: kwacha(a.price), bold: true, size: 13 }, { t: 'on ' + day(a.paid_at) }] },
    { label: 'Made up of', lines: [{ t: 'Item money ' + kwacha(a.item_cost) }, { t: 'Service fee ' + kwacha(a.service_fee) }] },
  ])
  boxes(ctx, [{ label: 'Item', lines: [{ t: a.quantity + ' x ' + a.item_name, bold: true }, ...(a.item_spec ? [{ t: a.item_spec }] : [])] }])
  heading(ctx, 'Terms')
  ;(a.terms || []).forEach((t, i) => { room(ctx, 30); const before = ctx.y; text(ctx, t, { x: M + 16, width: W - 2 * M - 16, size: 9.6 }); ctx.page.drawText(String(i + 1) + '.', { x: M, y: before - 9.6, size: 9.6, font: ctx.f.b, color: INK }); ctx.y -= 4 })
  room(ctx, 150)
  heading(ctx, 'Agreed by')
  boxes(ctx, [
    { label: 'Seller', lines: [{ t: a.seller_name || '', bold: true }, { t: 'Agreed electronically on ' + stamp(a.seller_agreed_at) + ', by ' + (salam ? "switching this item to Order ahead and ticking the seller's promise" : 'listing this item as We buy it for you') + (a.seller_signer ? ' (account: ' + a.seller_signer + ')' : ''), size: 8.5, color: MUTED }, { t: 'Agreed', bold: true, color: GREEN }] },
    { label: 'Buyer', lines: [{ t: a.buyer_name || '', bold: true }, { t: 'Agreed electronically on ' + stamp(a.buyer_agreed_at) + ', at checkout, by ticking "I have read and agree to the ' + (salam ? 'Order ahead' : 'We-buy-it-for-you') + ' agreement"', size: 8.5, color: MUTED }, { t: 'Agreed', bold: true, color: GREEN }] },
    { label: 'Witnessed by', lines: [{ t: 'ZaMarket', bold: true }, { t: 'Price received in full on ' + stamp(a.paid_at) + '. Agreement written and sent to both sides the same day.', size: 8.5, color: MUTED }, { t: 'Recorded', bold: true, color: GREEN }] },
  ])
  signature(ctx, 'Witnessed for ZaMarket')
  await footer(ctx, SITE + '/agreement/' + a.ref + (a.view_key ? '?k=' + a.view_key : ''), 'Both sides received this agreement by email. It cannot be changed after it was made.')
  return ctx.doc.save()
}

// --- payout statement ------------------------------------------------------
export async function statementPdf(s) {
  const affiliate = s.payee_type === 'reseller'
  const ctx = await start('Payout statement', ['No. ' + s.number + '  -  ' + (affiliate ? 'Affiliate' : 'Seller'), 'Paid ' + day(s.paid_at)])
  boxes(ctx, [
    { label: 'Paid to', lines: [{ t: s.payee_name || '', bold: true }, { t: [s.payee_code ? 'Affiliate code ' + s.payee_code : null, s.payee_phone].filter(Boolean).join('  -  ') }] },
    { label: 'Payment', lines: [{ t: method(s.method) }, ...(s.reference ? [{ t: 'Reference ' + s.reference }] : [])], stamp: 'PAID' },
  ])
  const lines = s.lines || []
  if (affiliate) {
    table(ctx, [{ key: 'order', label: 'Order', w: 0.12 }, { key: 'date', label: 'Date', w: 0.14 }, { key: 'label', label: 'Item', w: 0.44 }, { key: 'sale', label: 'Sale', w: 0.15, right: true }, { key: 'amount', label: 'Commission', w: 0.15, right: true }],
      lines.map((l) => ({ order: String(l.order_number ?? ''), date: l.date ? new Date(l.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '', label: l.label, sale: l.sale == null ? '' : kwacha(l.sale), amount: kwacha(l.amount) })))
  } else {
    table(ctx, [{ key: 'order', label: 'Order', w: 0.11 }, { key: 'label', label: 'Item', w: 0.41 }, { key: 'sale', label: 'Sale', w: 0.16, right: true }, { key: 'fee', label: 'ZaMarket', w: 0.16, right: true }, { key: 'amount', label: 'You receive', w: 0.16, right: true }],
      lines.map((l) => ({ order: String(l.order_number ?? ''), label: l.label, sale: l.sale == null ? '' : kwacha(l.sale), fee: l.sale == null ? '' : kwacha(l.fee), amount: kwacha(l.amount) })))
  }
  totals(ctx, [['Total paid', kwacha(s.total), true]])
  boxes(ctx, [{ label: 'How this was worked out', lines: [{ t: affiliate ? 'Commission is paid on completed orders, after the 24-hour waiting time. Nothing was deducted.' : 'You receive what you asked for on each item; ZaMarket\'s share was added on top of your price. Order ahead and We-buy-it-for-you lines are paid when the buyer pays.', size: 9 }, { t: 'Keep this statement for your records; a copy stays in your ZaMarket dashboard.', size: 9 }] }])
  signature(ctx, 'Paid by')
  await footer(ctx, SITE + (affiliate ? '/sell/commissions' : '/vendor/payouts'), 'Issued and signed electronically by ZaMarket.')
  return ctx.doc.save()
}

// Turn the bytes into a download in the browser.
export function downloadPdf(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a'); a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export const docFilename = (type, d) => ({
  receipt: `ZaMarket receipt ${d.number}.pdf`,
  agreement: `ZaMarket agreement ${d.ref}.pdf`,
  statement: `ZaMarket payout statement ${d.number}.pdf`,
}[type])
export const buildDoc = (type, d) => ({ receipt: receiptPdf, agreement: agreementPdf, statement: statementPdf }[type])(d)
